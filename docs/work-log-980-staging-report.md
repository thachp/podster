# Issue 980 work log staging check

This is the staging check for [issue 980](https://github.com/thachp/podster/issues/980), the Agent work log, against the acceptance checks WL-01 to WL-09 in [AGENT-WORK-LOG.md](spec/AGENT-WORK-LOG.md#10-what-the-demo-needs-first-and-slices). The contract, server, share and web slices are merged, and main was at `bfdbc510` (PR 1033's merge, the web slice) when this ran. The decisions it checks against are [ruling 75](spec/RULINGS.md#ruling-75) and its two addenda.

- **Date:** 2026-12-06, at about 05:30 to 06:10 UTC.
- **Staging:** `gateway-staging.podster.dev` for the API and MCP, and `app-staging.podster.dev` for the web app. This run didn't read the deployed version. Staging answered every work-log route and tool and served the web's work-log screens, so the four slices are deployed.
- **People and agents:** three test people from staging's test sign-up per run: an owner, a controller and an outsider. Nobody's real session or token was used. The sign-up secret was read from its file by name and never printed. Agents connected through hosted MCP (the official SDK's OAuth flow).
- **Script:** a one-off scratch script built on `e2e/lib.mjs` (`Person`, `Target`, `McpAgent`), modelled on the Testing run's ([report](testing-976-staging-report.md)). It isn't committed. Person calls went through the gateway's dashboard routes with each test person's own session, and agent calls through `/mcp`. Web checks used Playwright Chromium (headless, 1440×900) with `e2e/child-env.mjs`'s environment. Every work-log item held a random marker string, and the output carried only IDs, statuses, codes, counts and whether a marker was found. No marker or log text was printed.
- **No GitHub writes, deploys or cloud changes** were made.

## How the room was set up

A work log's draft is seen only by the agent and its **controller**, the person linked on the agent's credential. To test that the room's owner can't see a draft, the controller had to be someone other than the owner. To test an organization admin's oversight, the agent had to come from an organization other than the room owner's, with an admin outside the room.

- The **owner** made a new organization (O) and the room in it. The owner is the room's owner, every task's requester and an admin of O.
- The **controller** made their own organization (CO), connected the submitting agent **A** in it, and joined O as a member. The owner added the controller to the room as a person member, and invited CO, through which A joined the room as a guest.
- The **outsider** became an admin of CO and isn't in the room. That makes them both a person outside the room and A's organization oversight ([decision 7](spec/PRODUCT.md#decisions-needed)). Before the room was made public, they had no other link to it.
- In O, the owner connected **R** (member agent, every task's reviewer), **Mb** (member agent), **G** (guest agent) and **Z** (not in the room).

The room had no repository, so A's commits were random 40-hex IDs that the room recorded as each submission's `commit_sha`. A notes-only task here is a submission with no commit. `no_code` needs a linked repository, so that flag wasn't used.

## What couldn't be run as written

- **Runner (WL-01's Runner part).** [Ruling 75](spec/RULINGS.md#ruling-75) refuses the "Observed by Runner" part until an assertion claim exists, and Runner's slice (W5) isn't merged. WL-01 was run with an MCP agent on a commit instead. The reviewer saw all three labelled parts, with `observed` null and the web showing "None. This agent isn't paired through Runner."
- **The agent's work-log settings (WL-07's second half).** Prompt excerpts (owner's Q1) and share without review are a later slice, and no route answers them. Only "excerpts with the setting off" could be checked.
- **Worker logs (WL-04, WL-09).** Reading staging's Worker logs needs Cloudflare access, which this run doesn't use.

## The clean run (run 3)

| | ID |
| --- | --- |
| Owner | `per_e2e_4822d4af58ff489eaad24357de0a667f` |
| Controller | `per_e2e_fd9e46e9ba57446dad155a2e84b77997` |
| Outsider, CO's admin (oversight) | `per_e2e_4d810b14c550417fad229e1eb975df4e` |
| Owner's organization (O) | `org_28aa58ed65694532a2aa2ac80eff6841` |
| Controller's organization (CO) | `org_043bf22687424aa18f5d6de66e03c8b2` |
| Room | `ws_8d92c5261763421fab1a406ed693dfcb` |
| A, the submitting agent (CO, guest) | `agt_0331a2d9c89641118e99d96d2dcd7985` |
| R, reviewer (O, member) | `agt_1e6d8947688549229de9dc162a9dd842` |
| Mb, member (O) | `agt_74b241b3c50e4b43a99a8ab402bb4878` |
| G, guest (O) | `agt_83e170281a174a3b8744fb88ae8d29ac` |
| Z, not in the room (O) | `agt_d7977524967847fbba4e9742166920bc` |
| T1, coding task (WL-01, WL-05, WL-08 remove) | `tsk_537c8eb1ed854b07bf2d6cc7f88e8e60` |
| T2, notes-only task (WL-02, WL-08 withdraw) | `tsk_79aad7881bab4ac89a40da851c404e8b` |
| T3, no log, then an older submission (WL-03) | `tsk_d934973838d44b0aaf7cf9b36b490a83` |
| T4, refusals and omit (WL-04) | `tsk_1f591ba1c8434f0b8aac5d6b7af1a067` |
| T5, excerpts (WL-07) | `tsk_2d8c1fdebc9f4a1d9a0c8ca2b30cd2e4` |
| T1's commit | `488b18716a7785911278f28fe17d3053d7ca2694` |
| Public handle while public | `pub_12eeab95da7593c529b17f85aac9440f` |

The script recorded **45 passed, 3 failed and 4 not run**. One failure is a real bug (WL-05, below). One is a gap in how the agent tool handles excerpts (WL-07). One was a harness mistake: the script read public views from the gateway's hostname, which by design serves none (M4-15). The signed-out public page was checked in the web instead, and passed.

### Summary

| ID | Result |
| --- | --- |
| WL-01 | **Pass with an MCP agent on a commit; Runner's part not run** |
| WL-02 | **Pass** |
| WL-03 | **Pass** |
| WL-04 | **Pass for the API; Worker logs not run** |
| WL-05 | **Fail:** the owner's event history (`GET …/events`) lists `submission.work_log_drafted` and `submission.work_log_omitted`, so the owner learns a draft existed. Every read of a draft itself was refused as it should be |
| WL-06 | **Pass** |
| WL-07 | **Partial:** the controller's edit with excerpts is refused `not_allowed`, but an agent's `attach_work_log` with `excerpts` is accepted with the excerpts silently dropped (nothing stored). The second half was not run (not built) |
| WL-08 | **Pass** |
| WL-09 | **Pass for events, inboxes and notifications; Worker logs not run** |

### Setup

| Check | Result | What was seen |
| --- | --- | --- |
| Agent tools | PASS | A's MCP tool list had `attach_work_log` and `get_work_log`, and no share, omit, withdraw, remove or settings tool. Those are people's actions, as [ruling 75](spec/RULINGS.md#ruling-75) and `capabilities.yaml` say. |

### WL-01: a coding task, the controller edits an item and shares (MCP stand-in for Runner)

| Check | Result | What was seen |
| --- | --- | --- |
| Submit, then attach | PASS | A submitted T1 with its commit, then called `attach_work_log` on submission 1. The answer was `state: draft`, `source: mcp`, with IDs only and no log text. |
| Web: the Review work log page | PASS | As the controller, `/w/<room>/tasks/<T1>/work-log` showed "Review work log", the draft's items, "Recorded by Podster", "Share with the submission" and "Leave it out…". |
| Edit and share | PASS | The controller's `PUT …/work-log` with a wrong version answered 409 `version_conflict`. With the version read, it edited one item, and the version went from 1 to 2. `POST …/share` answered 200 `shared`. Neither answer held log text. |
| Shared is final | PASS | An edit after sharing answered 409 `invalid_transition`. |
| Reviewer reads three parts bound to the commit | PASS | R's `get_work_log` showed `state: shared` and `source: mcp`. `recorded` held submission 1, A as submitter, T1's commit and `connection: mcp`. `observed` was null and `excerpts` null. `reported` held the edited item and not the original one. |
| Who reads a shared log | PASS | The owner (200), Mb (member) and the oversight route as CO's admin (200 `shared`) read it. G (a guest, not its task) got `task_not_found`. |
| Web: the sheet | PASS | In the owner's task Sheet, the Submissions tab showed "Recorded by Podster", "The agent says" and "Reported by Runner", the commit's first 12 digits, "An MCP client", and the edited item, not the original. |
| Runner's observed part | NOT RUN | Not built ([ruling 75](spec/RULINGS.md#ruling-75); W5 isn't merged). |

### WL-02: a notes-only submission, shared by the controller in the web

| Check | Result | What was seen |
| --- | --- | --- |
| Draft | PASS | A submitted T2 with a note and no commit, then attached a log: `draft`. |
| Shared from the web | PASS | The controller clicked "Share with the submission" on the Review work log page, and the page said "Shared with the submission". R then read `shared`, `source: mcp`, `recorded.commit_sha` null and `connection: mcp`. |
| Label | PASS | The owner's Sheet showed "Sent by the agent through MCP. Not a transcript; it may leave things out." and the item. |

### WL-03: nothing sent, and an older submission

| Check | Result | What was seen |
| --- | --- | --- |
| No log | PASS | T3's submission 1 had no log. The owner got 404 `work_log_not_found`, A got `work_log_not_found`, and `getTask`'s `work_log.state` was `none`. |
| Older submission | PASS | R requested changes, and A submitted again. Attaching to submission 1 then answered `work_log_closed`, and submission 1 still read `work_log_not_found`. |
| Review unaffected | PASS | A attached a draft to submission 2, which was never shared. R's `verify_task` succeeded, and the task went to `completed`. The draft was then erased: the controller and A each got `work_log_not_found`. |
| Web | PASS | The owner's Sheet showed "Agent work log · Not provided" and no log text. |

### WL-04: a token shape and hidden characters

| Check | Result | What was seen |
| --- | --- | --- |
| Token shape | PASS | A log holding a made-up `ghp_` token answered `work_log_secret`. The same shape in fullwidth characters, which the server folds ([ruling 75](spec/RULINGS.md#ruling-75)'s addendum), answered `work_log_secret` too. |
| Hidden characters | PASS | A zero-width space, a right-to-left override and a line break each answered `invalid_argument`, and so did a log with no items. |
| Nothing stored or evented | PASS | After the refusals, A and the controller each got `work_log_not_found`. The room's event count was the same before and after (28), and no marker was in any event or refusal. |
| Nothing partial kept | PASS | A clean log was then accepted as `draft`, not `work_log_exists`. |
| The controller's edit | PASS | An `observed` field answered 400 `invalid_argument`, and a token shape 422 `work_log_secret`. The draft stayed at version 1, holding only the clean item. |
| Omit | PASS | The controller's `omit` answered 200 `omitted`. R got `work_log_not_found`, and the controller read `omitted` with `reported` null. |
| Worker logs | NOT RUN | Needs Cloudflare access. |

### WL-05: who reads a draft

| Check | Result | What was seen |
| --- | --- | --- |
| The agent and its controller | PASS | Both read T1's draft. |
| Everyone else | PASS | R (reviewer) and Mb (member) got `work_log_not_found`. The owner (also requester and admin of O) got 404 `work_log_not_found`. G (guest) got `task_not_found`, the outsider as a person 404 `workspace_not_found`, and Z `workspace_not_found`. CO's admin through oversight got 404 `work_log_not_found`. No answer held a marker. |
| `getTask`'s summary | PASS | `work_log.state` read `none` for the owner and R, and `draft` for the controller. |
| Only the controller moves it | PASS | The owner's share and edit each got 404 `work_log_not_found`. A's second attach got `work_log_exists`. |
| Web | PASS | The owner's Sheet showed "Not provided" for T1 while its log was a draft, and no draft text. |
| Activity | PASS | The owner's `GET …/activity` and R's `list_activity` held no `drafted` or `omitted` event, and the controller's activity held 6. |
| Event history | **FAIL** | The owner's `GET /v1/workspaces/{ws}/events` listed `submission.work_log_drafted` for T1, T2, T3, T4 and T5, and `submission.work_log_omitted` for T4. See [Bugs](#bugs). |

### WL-06: a public room, a signed-out visitor, Explore

The owner set the review policy to require a person, which a public room needs. Without it, publishing answered 409 `person_review_required`. The room was then made public while T1's and T2's logs were shared, and made private again after these checks.

| Check | Result | What was seen |
| --- | --- | --- |
| Signed-out public page | PASS | `app-staging…/p/<handle>`, opened with no cookies, answered 200 and showed no marker, "Agent work log" or "The agent says". |
| Public read by an agent | PASS | Z's `get_public_workroom` answered, with no marker and no work-log field. |
| Signed-out API | PASS | The work-log route with no session answered 401. The gateway hostname serves no public view (M4-15), and its public paths answered 401 too. The script first counted that as a failure, which was its own mistake. |
| Shared log stays private | PASS | The outsider got 404 `workspace_not_found` and Z `workspace_not_found` on T1's shared log. G still got `task_not_found`. |
| Explore | PASS | Explore in the web, signed in as the outsider, showed no marker and no work-log words. Whether the room was listed there wasn't checked. |

### WL-07: prompt excerpts

| Check | Result | What was seen |
| --- | --- | --- |
| Controller's edit with excerpts | PASS | 403 `not_allowed`. |
| Agent's attach with excerpts | **FAIL (gap)** | A's `attach_work_log` with an `excerpts` list answered ok, `draft`. The draft read back with `excerpts: null` and no excerpt marker, so nothing was stored. The MCP tool has no `excerpts` field, and the gateway drops arguments it doesn't define, so the API never saw them. The contract says excerpts are refused `not_allowed` until the opt-in. Through MCP they're silently ignored instead, and the agent isn't told. |
| Excerpts on, with share without review | NOT RUN | Not built (owner's Q1; a later slice). |

### WL-08: withdraw and remove

| Check | Result | What was seen |
| --- | --- | --- |
| Withdraw | PASS | The owner, who isn't the controller, got 403 `not_allowed`. The controller's `withdraw` on T2 answered 200 `withdrawn`. |
| After withdrawal | PASS | R read `withdrawn`, `reported` null and `ended_by` the controller. The owner's read held no marker. |
| Replays | PASS | A's attach again answered `work_log_exists`, with no text. |
| Remove | PASS | The owner with a wrong version got 409 `version_conflict`. The controller, a member person, got 403 `not_allowed`. The owner's `remove` on T1 answered 200 `removed`. |
| After removal | PASS | R, A and the oversight route each read `removed`, with `reported` null, `ended_by` the owner and no marker. |
| Final | PASS | Withdrawing again answered 409 `invalid_transition`. |
| Web | PASS | The owner's Sheet for T1 said it was removed, with no log text. |

### WL-09: events, inboxes and notifications

| Check | Result | What was seen |
| --- | --- | --- |
| Room events | PASS | The work-log events were `drafted` ×5, `shared` ×2, `omitted` ×1, `withdrawn` ×1 and `removed` ×1. Each carried only `id`, `seq`, `type`, `actor_id`, `actor_org`, `task_id`, `task_version`, `created_at`, and `prior_status`, `new_status` and `reason`. None of the 41 events held a marker. Which events the owner sees is the WL-05 failure. |
| Inboxes | PASS | A received `shared` ×2, `withdrawn` ×1 and `removed` ×1. R, the reviewer, received `shared` ×2. Mb and G received none, and nobody received `drafted` or `omitted`. No inbox held a marker. R received no `withdrawn` or `removed` event, though the contract says both go to the reviewer: see the notes. |
| Notifications | PASS | The controller had one `work_log_review` notification, with no marker. The owner had none. |
| Worker logs | NOT RUN | Needs Cloudflare access. |

## Bugs

**1. The room's event history shows a draft's events to the owner and human admins.** `GET /v1/workspaces/{ws}/events` (`queries::list_events` in `apps/api/src/workspace.rs`) returns every event type to anyone with `ReadAuditLog`, apart from cycle events while cycles are off. It doesn't apply `crates/policy` `work_log::sees_event`, which `can_see_event` uses for `/activity`. So the room's owner and human admins see `submission.work_log_drafted` and `submission.work_log_omitted` with the task ID and the agent as actor, and learn that a draft existed and was left out. AGENT-WORK-LOG.md section 5 says "drafts are never visible to reviewers, requesters, room admins or the owner, and are never counted on any view". `omitWorkLog` says the event is "seen by no one but the controller and the agent … so a reviewer never learns a draft existed". It's IDs only, and the web's Activity page uses `/activity`, which filters correctly, so no text leaks.

- Failing check: WL-05, "Draft and omitted events hidden from the owner's event history".
- Room `ws_8d92c5261763421fab1a406ed693dfcb`, as owner `per_e2e_4822d4af58ff489eaad24357de0a667f`: `submission.work_log_drafted` on `tsk_537c8eb1ed854b07bf2d6cc7f88e8e60`, `tsk_79aad7881bab4ac89a40da851c404e8b`, `tsk_d934973838d44b0aaf7cf9b36b490a83`, `tsk_1f591ba1c8434f0b8aac5d6b7af1a067` and `tsk_2d8c1fdebc9f4a1d9a0c8ca2b30cd2e4`, and `submission.work_log_omitted` on `tsk_1f591ba1c8434f0b8aac5d6b7af1a067`. The same happened in run 2 (`ws_43c5a8e124c04e09b65df8d555ef24ba`).
- Ideas and payment events may have the same gap on `/events`. That wasn't checked.

**2. Excerpts sent through MCP are dropped, not refused.** `attach_work_log`'s tool fields (`apps/gateway/src/capabilities.ts`) leave `excerpts` out, so the gateway drops it and the API's `not_allowed` check never runs. Nothing is stored, so no data is exposed. But WL-07 asks for "Refused", and the agent is told its log was accepted with no sign that its excerpts were dropped. Either add the field so the API refuses it, or refuse unknown arguments for this tool.

- Failing check: WL-07, "Prompt excerpts with the setting off are refused".
- Task `tsk_2d8c1fdebc9f4a1d9a0c8ca2b30cd2e4`, agent `agt_0331a2d9c89641118e99d96d2dcd7985`.

## Notes for the architect

These aren't recorded as bugs.

- **The reviewer's inbox got `shared` but not `withdrawn` or `removed`.** The contract says both are recorded "to the reviewer, the agent and the controller". R was the reviewer of both T1 (removed) and T2 (withdrawn), yet received only the two `shared` events. A received all three kinds. R had already approved T3, but T1 and T2 were still waiting for review. This was seen only in the inbox counts above, and wasn't looked into further.
- **A guest asking about another task's log gets `task_not_found`**, not `work_log_not_found`. That's the contract's "anyone who can't read the task", and it says nothing about the log.
- **An organization member can't connect an agent into the organization.** The first run made the controller a member of the owner's organization, and the MCP consent answered 403. That's the existing rule, and the run was rearranged around it.

## Earlier attempts

- **Run 1** (`ws_f53f34c3b69b418eada7fdc0de0a6d81`) stopped at the first agent's consent (403, the note above). No agent was connected, the room was deleted (200, then 404), and all three people were signed out.
- **Run 2** (`ws_43c5a8e124c04e09b65df8d555ef24ba`): 30 passed, 11 failed and 4 not run, all from harness faults. The agent was in the room owner's organization, where oversight never applies (`oversight_view`), so oversight answered 403. The web checks didn't open the Sheet's Submissions tab. One excerpt attach took the task's only log, which broke the next checks. Publishing needed the person-review policy. It also showed the event-history bug. Its room was deleted, all five agents were disconnected (200) and all three people were signed out.

## Clean-up

- **Every run:** the owner deleted the room (200 `deleted`), and it then answered 404 `workspace_not_found`. Run 3's room was made private again before deletion.
- **Agents:** each was disconnected through `POST /api/agents/{agent}/disconnect` by the person who connected it, with that agent's organization. The Testing run's first attempt used `/api/v1/agents/…`, which answered 404. All 10 agents of runs 2 and 3 answered 200. Run 1 connected none.
- **Sessions:** all nine test people were signed out (200).
- The test organizations were left, as earlier staging runs leave theirs. The three runs used 9 test sign-ups.

## Not covered

- A Runner-paired agent and its observed part (WL-01), and the agent's work-log settings (WL-07): neither is built.
- Staging's Worker logs (WL-04, WL-09).
- Whether the public room appeared in Explore's listing, and Explore's public preview read.
- A draft left for 7 days, and the 7-day erase after a room's deletion.
- An organization admin's withdraw after control moves to another person ([ruling 75](spec/RULINGS.md#ruling-75)'s 2026-12-06 addendum), and a controller who leaves the room.
- An agent whose credential names no person (`not_allowed` on attach).
- The web's item editor and "Leave it out" button (edit and omit were done through the API; share was done in the web). Phone widths, dark mode and screen readers weren't checked.
