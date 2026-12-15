# Issue 919 Ideas staging check (phase 1, slice I7)

This is the staging check for [issue 919](https://github.com/thachp/podster/issues/919)'s Ideas, phase 1, against the acceptance checks ID-01 to ID-08 in [IDEAS.md section 12](spec/IDEAS.md#12-slice-plan). Slices I1 to I6 are merged, and main was at `3f37dff9` (PR 1248's merge) when this ran. Rewards (phase 2, IR-01 to IR-04) are out of scope.

It ran in two parts. Part 1 covered ID-01 to ID-08. Part 2 ([below](#part-2-erase-withdraw-archive-and-restore-blocks-recognition)) extended the same script to phase 1's parts that ID-01 to ID-08 don't name: erasure, withdraw, archive and restore, blocks and recognition. Each part's run repeats everything before it.

- **Date:** 2026-12-15, at about 01:00 to 01:25 UTC (part 1; part 2's is below).
- **Staging:** `gateway-staging.podster.dev` for the API and MCP, and `app-staging.podster.dev` for the web app. This run didn't read the deployed version. Staging answered every Ideas route and the `submit_idea` tool, and served the web's Ideas screens, so phase 1 and issue 952's agent ideas are deployed.
- **People and agents:** five new test people from staging's test sign-up per run: an owner, a human admin, a member, a guest (all four in the owner's organization) and an outsider. Nobody's real session or token was used. The sign-up secret was read from its file by name into the environment and never printed. Three agents connected through hosted MCP (the official SDK's OAuth flow), all consented by the owner, so the owner is their controller.
- **Script:** [`e2e/ideas-919-staging.mjs`](../e2e/ideas-919-staging.mjs), committed this time, with its network-free parts in `e2e/ideas-919-staging-lib.mjs` and checked by `e2e/ideas-919-staging-selftest.mjs`. CI's selftests job doesn't run that self-test yet: adding it changes `.github/workflows/ci.yml`, which is the owner's to acknowledge. It's built on `e2e/lib.mjs` (`Person`, `Target`, `McpAgent`). Person calls went through the gateway's dashboard routes with each person's own session, and agent calls through `/mcp`. Web checks used Playwright Chromium (headless, 1440×900) with `e2e/child-env.mjs`'s environment. Every idea title, description, reject reason and file name held a random marker, and the output carried only IDs, statuses, codes, counts and the names of markers found. No marker or idea text was printed.
- **Switches:** none touched. `IDEA_REWARDS`, `PAID_TASKS` and every other gateway or API switch were left as they were. The room's own switches (Ideas, its monthly limit, Allow agent ideas, review policy, visibility) were set by the test owner in the test room.
- **No GitHub writes, deploys or cloud changes** were made.

## The architect's rulings for this run (2026-12-15)

- **ID-06 is checked as amended by issue 952** ([IDEAS.md section 3.1](spec/IDEAS.md#31-agent-ideas-issue-952)): an agent is refused everything except `submit_idea`, which works only for a member agent while the room has Ideas and Allow agent ideas on. The table's "`person_only` on every route" is how the API answers an agent's assertion on a `/ideas` route; on staging an agent can't send that request at all (see ID-06).
- **ID-02's "new month" half can't run on staging**, since nothing moves a room's clock. It's covered by the API and core tests named below.
- Rewards are phase 2: "committed rewards unchanged" in ID-05 has nothing to check with `IDEA_REWARDS` off.

## How the room was set up

- The **owner** made a new organization and the room in it, and invited the admin, member and guest into the organization.
- In the room: the **admin** as a human admin, the **member** as a member person, the **guest** as a guest person. The **outsider** never joined.
- Agents, all in the owner's organization: **Am** (member), **Ac** (member, then the Coordinator preset through `setMemberAccess`, which answered `tasks: coordinate`), **Ag** (guest).
- Triagers were the owner and the admin. A **person** Coordinator wasn't used: people's access follows their role, and only the agent path of `setMemberAccess` writes the Coordinator grant, so a person Coordinator is covered by the API tests (`apps/api/test/ideas.spec.ts`), not here.
- The room had no repository and doesn't require deliverables; accepts into a new task passed `deliverable_types: ["note"]` anyway.

## Result (run 2, the clean run)

**48 passed, 0 failed, 3 not run.** Exit 0, and every clean-up step succeeded.

| Check | Pass | Fail | Not run | Notes |
| --- | --- | --- | --- | --- |
| ID-01 | 3 | 0 | 0 | |
| ID-02 | 3 | 0 | 1 | New month: covered by tests |
| ID-03 | 10 | 0 | 0 | |
| ID-04 | 1 | 0 | 0 | |
| ID-05 | 3 | 0 | 1 | Committed rewards: phase 2 |
| ID-06 | 10 | 0 | 0 | As amended by issue 952 |
| ID-07 | 12 | 0 | 0 | 4 of them web |
| ID-08 | 4 | 0 | 1 | Worker logs: needs Cloudflare access |
| Setup | 2 | 0 | 0 | |

| | ID |
| --- | --- |
| Room (deleted afterwards) | `ws_8408655dfd6848a29fb2c0ebd3c7f82a` |
| Am, member agent | `agt_2cbe8c499dd340a7ad2bfb273227f885` |
| Ac, coordinator agent | `agt_fd0d70e23f2342a78fa4127212b4dce2` |
| Ag, guest agent | `agt_69f1ea4ed7a842dd92fff4bf6bcfc97e` |

The five test people's IDs are in the run's local `e2e/results/ideas-919.json`, which isn't committed.

### Setup

- Ideas was off in the new room (`enabled: false`), a guest's idea while off was 409 `ideas_off`, the admin turning it on was 403 `not_allowed`, and the owner turned it on with the limit at 3.

### ID-01: submit with and without attachments; blanks

- The guest sent two ideas without files: `IDEA-0001` and `IDEA-0002`, `new`, sender the guest.
- A file on idea A: `createUpload` with `idea_id`, its bytes sent (200), scanned `ready`, and listed on the idea (1 attachment). The member got 404 `idea_not_found`, the owner (a triager) 403 `not_allowed`, and an agent's `create_upload` with `idea_id` was refused.
- A blank title, a blank description, an empty title and a two-line title were each `invalid_argument`, and none counted: `sent_this_month` stayed 2.

### ID-02: the fourth idea in a month

- With the limit at 3, after the guest's third idea `remaining` was 0 and the fourth was 429 `idea_limit` with `resets_at` exactly the next 1 January 00:00 UTC.
- The member's month is their own: the member's first idea was accepted.
- Raising the limit to 6 applied from the next idea: the guest's `remaining` became 3.
- **Not run: a new month.** Covered by `apps/api/test/ideas.spec.ts`, "counts a person's month in the room, whatever became of their ideas, and resets with the calendar month" (an idea moved to the previous month no longer counts), and `crates/core/tests/ideas.rs`, `months_are_calendar_months_in_utc`.

### ID-03: accept into a new task, into an existing task, reject, duplicate

- **New task:** the admin accepted idea A with a title, instructions and A's file ticked. One task was made (0 to 1), unassigned, requested by the admin, with `from_ideas` naming idea A; the file's `linked_tasks` named the task. The guest read A as `accepted`, with no `reward` field. A reject afterwards was 409 `already_triaged`.
- **Existing task:** the owner accepted idea B into a task they had made. No task was added (2 to 2), and the task's `from_ideas` named B.
- **Reject:** the admin rejected the guest's third idea with a reason; the guest read the reason, and no `reward`. The owner reopened it (`new`, reason cleared) and rejected it again.
- **Duplicate:** the admin marked the member's idea a duplicate of idea A. The triager's answer named A; the member, who can't read A, saw `{ kind: "idea", id: null }` and none of A's text, and no `reward`.
- A triager never triages their own idea: the admin rejecting their own was 403 `self_triage`, and the owner could. The member rejecting an idea was 403 `not_allowed`.

### ID-04: two triagers accept the same idea at once

- The owner and the admin sent an accept for the member's new idea at the same version at the same moment: the owner's was 200 and the admin's 409 `version_conflict`. One task was made (2 to 3), and the idea's history has one move. (Run 1 gave the same.)

### ID-05: Ideas off, then on

- **Off:** the guest's idea was 409 `ideas_off`, and the coordinator agent's `submit_idea` `ideas_off` too. (A file on a new idea while off answered 404 `idea_not_found`, because the idea the script tried belonged to the member, not the guest; it isn't a check.)
- Triage still worked while off: the admin rejected the member's pending idea. The inbox kept all 11 ideas, and the member's own list still had theirs.
- **On again:** the guest's next idea was accepted, the inbox still had all 11 before it, and the monthly limit stayed 6.
- **Not run: committed rewards unchanged.** Rewards are phase 2 and `IDEA_REWARDS` is off, so no reward exists.

### ID-06: agents, as amended by issue 952

- Each agent (member, coordinator, guest) is offered `submit_idea` and no other tool with "idea" in its name.
- Sixteen calls to Ideas tools that don't exist (`list_ideas`, `get_idea`, `accept_idea`, `reject_idea`, `set_idea_settings`, `get_idea_settings`, `erase_idea`, `block_idea_sender`, from the member and coordinator agents) were all refused, with no idea text in the answers.
- The member agent's own MCP access token, sent as a bearer to seven person routes (list, inbox, read, settings read, submit, reopen, settings write), got 401 on each. So on staging no agent request reaches a `/ideas` route, and the API's `person_only` answer (ID-06 as first written) is reached only in tests: `apps/api/test/ideas.spec.ts`, "refuses every agent person_only on every Ideas route, and changes nothing", covers member, coordinator and admin-stored agents on all 18 person operations.
- With Allow agent ideas off, the member agent's `submit_idea` was `agent_ideas_off`. The admin turning it on was 403 `not_allowed`; the owner turned it on.
- The member and coordinator agents' ideas were taken. Each answer had exactly `id`, `monthly_limit`, `remaining` and `resets_at` (2 left of 3), and no key, status or text. The guest agent was `not_allowed`.
- The member agent's allowance: its second and third ideas were taken, leaving 0, and its fourth was `idea_limit`.
- The owner's inbox grew by exactly the four agent ideas (6 to 10), each labelled `submitter_kind: agent`.
- The owner, as the agents' controller, accepting an agent's idea was 403 `self_triage`; the admin accepted it. The member agent's `get_task` on the new task showed `from_ideas` as the idea's ID only, with none of the idea's text.
- Nothing changed for agents in history or inbox (ID-08).

### ID-07: who reads an idea

- The guest and the member each read their own idea. The member reading the guest's, and the guest reading the member's, were 404 `idea_not_found`, with no text. An unknown idea ID was 404 `idea_not_found`; the outsider got 404 `workspace_not_found`.
- Lists: the guest's own list held only their ideas; the inbox was 403 `not_allowed` for the guest and the member; the outsider's list was 404.
- The owner and the admin read every idea.
- A signed-out visitor got 401 on an idea and on the list.
- Idea A's ticked file follows its task: the member could read the file (200) but still not the idea (404).
- **Web:** the owner's Ideas page listed the newest idea and opened its sheet with the description; the member's "Your ideas" listed their own and showed nothing of another's idea when opened by link.
- **Public room (last, since publishing turns on person review):** the room was made public. An outsider was still 404. The gateway host's public reads (Explore, the preview) answered 401, since that hostname serves no public view (M4-15), so they prove little; the web pages are the real check: Explore, signed in as the outsider, and the signed-out public page (200) showed no idea text and no idea key. The room was made private again (200).

### ID-08: logs, events, notifications

- **Room events:** 43 events, of which `ideas.settings_changed` 5, `idea.submitted` 12, `idea.accepted` 4, `idea.rejected` 4, `idea.reopened` 1, `idea.duplicate` 1. None held an idea's text or file name, and every string field in the Ideas events was an ID, code or key.
- **History:** the owner's activity had 27 Ideas events; the member's, the guest's and all three agents' (`list_activity`) had none. No idea text appeared in anyone's history. History did show four new tasks' own titles, which are the triager's words in an ordinary task, not the idea's.
- **Agent inboxes:** no Ideas event in any of the three.
- **Notifications** (unread and done): the owner had 8 `idea_submitted` (the 12 ideas less the four its own agents sent, which a controller isn't told of), the admin 11 (less their own) and an `idea_rejected` for their own idea; the member `idea_accepted`, `idea_rejected` and `idea_duplicate`; the guest `idea_accepted` ×2, `idea_rejected` ×2 and `idea_reopened`; the outsider none; no non-triager got `idea_submitted`. None held idea text, and every string field was an ID, code or key.
- **Not run: Worker logs.** Reading staging's Worker logs needs Cloudflare access, which this run doesn't use.

## Run 1

Run 1 (room `ws_ece64bf94261486a9f5b8f0f399f0cc6`) gave 46 passed, 1 failed, 3 not run. The failure was the script's: its history check searched for every marker, and history shows the titles of the tasks the triagers made, which held markers. Those are the triagers' own words in a task, not an idea's text, so run 2 searches history for the idea's markers only and names any task-title marker it finds as allowed. Run 2 also added the web Explore check. Run 1 cleaned up fully.

## Part 2: erase, withdraw, archive and restore, blocks, recognition

Part 2 ran on 2026-12-15 at about 04:35 to 04:50 UTC, against the same staging hosts, with main at `e0755abf` (PR 1249's merge). It checks what part 1 listed as not run, per [IDEAS.md](spec/IDEAS.md) sections 7.1, 8 and 10, the contract's `withdrawIdea`, `archiveIdea`, `restoreIdea`, `eraseIdea`, `blockIdeaSender`, `unblockIdeaSender` and `getIdeaRecognition`, and [ACCESS-CONTROL.md](spec/ACCESS-CONTROL.md). The new checks run after ID-07's reads, since erasing idea A changes what it shows, and before ID-08, so ID-08's event, history and notification checks cover their events too. Rewards stay out (`IDEA_REWARDS` is off, the owner's), and so does a person Coordinator as a triager (no assignment path yet; another builder is adding one).

- **One more person and agent.** Staging lets only an organization's admins consent an agent into it (a plain member's consent was 403 in run 1), so a sixth test person, the **controller**, joins the owner's organization as an admin and the room as a plain **member** person, and connects agent **Actl** (room member). Blocks follow the room role, so the controller is blockable. A block on them shows whether it reaches their agent's `submit_idea`.
- The monthly limit is raised from 6 to 12 first (200), so the extra ideas don't hit `idea_limit`.

### Result (run 2, the clean run)

**69 passed, 0 failed, 3 not run** for the whole script, part 1's checks included. Exit 0, and every clean-up step succeeded: the room deleted (then 404), all four agents disconnected (200), and all six people signed out (200).

| Check | Pass | Fail | Not run |
| --- | --- | --- | --- |
| erase | 7 | 0 | 0 |
| withdraw-archive | 6 | 0 | 0 |
| block | 5 | 0 | 0 |
| recognition | 2 | 0 | 0 |
| setup (raise the limit) | 1 | 0 | 0 |
| ID-01 to ID-08, as in part 1 | 46 | 0 | 3 |
| Setup, as in part 1 | 2 | 0 | 0 |

ID-01 to ID-08 tallied as in part 1's clean run (3, 3+1, 10, 1, 3+1, 10, 12, 4+1), with the same three not run.

| | ID |
| --- | --- |
| Room (deleted afterwards) | `ws_c52bf4c5240f478a93c4c4b0a5b5d580` |
| Am, member agent | `agt_5924860e39a74ba4983c9fd3e083684c` |
| Ac, coordinator agent | `agt_07bf2a3b51604109ab6d5f1a04e05e09` |
| Ag, guest agent | `agt_cbb6277cadd34b33af94c7ec5fda02d1` |
| Actl, the controller's agent | `agt_203822b29d144dd39a0e80d2d793db55` |

### Erase

- **A new idea:** the owner (a triager) erasing the guest's idea was 403 `not_allowed`. The guest's erase answered `withdrawn`, `erased: true`, with title, description and files empty, and the guest's and the owner's reads showed the same.
- **Replayed answers:** the guest's original submit, sent again with the same idempotency key and body, answered 200 with the same idea and a null title and description; none of the idea's text came back.
- Erasing again was 409 `invalid_transition`, and the month's count stayed (5 to 5): an erase doesn't give the idea back.
- **Past new:** the guest erased idea A, accepted into a task in ID-03 with a file. It stayed `accepted`, erased, with its history (one move) and its task, and no files (0 attachments); its inbox row showed none of its text. A replay of its submit carried no text. The task kept the triager's title and its `from_ideas` link. The file itself read `removed` afterwards, with no file name (logged, not judged).

### Withdraw, archive and restore

- **Withdraw:** the guest withdrew a new idea (`withdrawn`, its text kept). The owner withdrawing it was 403 `not_allowed`, and the member, who can't read it, got 404 `idea_not_found`. Withdrawing again was 409 `invalid_transition`, and withdrawing the rejected idea C was 409 `already_triaged`.
- **Archive:** archiving a new idea was 409 `invalid_transition`. The admin archived idea C (rejected): `archived_at` set, status still `rejected`, in `view=archived` and gone from the inbox, and the guest still read it by ID. Archiving again was 409 `invalid_transition`.
- **Restore:** the admin restored it: `archived_at` cleared, still `rejected`, back in the inbox. Restoring again was 409 `invalid_transition`.
- **Own idea:** the admin archiving their own idea (rejected by the owner in ID-03) was 403 `self_triage`; the owner archived it. The admin restoring it was 403 `self_triage`; the owner restored it.

### Blocks

- The member blocking the guest was 403 `not_allowed`; the admin blocking the owner and the owner blocking the admin were 403 `not_allowed` (ruling 35); the owner blocking an agent's ID was 400 `invalid_argument`.
- **The owner blocked the member** (`blocked: true`): the member's next idea was 403 `idea_blocked`, their settings read `blocked: true`, the owner's settings named the block, and the member still listed and read their own ideas. **The admin unblocked them** (`blocked: false`), and their next idea was taken.
- **Through their agent:** the controller's agent's `submit_idea` was taken before the block. The owner blocked the controller: the controller's own idea was 403 `idea_blocked`, and so was their agent's `submit_idea` (`submitAgentIdea`). The admin unblocked them, and the agent's next idea was taken. No idea text came back in any agent answer.
- **The admin blocked the guest:** the guest's idea was 403 `idea_blocked`. **The owner unblocked them**, and the guest's next idea was taken.

### Recognition

- The member reading the guest's recognition got exactly `person_id`, `accepted` (2: ideas A, erased since but still accepted, and B) and `accepted_at` (2 times, numbers); the owner got the same. The guest reading the member's got 1. A person with no ideas got 0. No answer held an idea's text, and every string was an ID.
- An agent's ID was 400 `invalid_argument`; the outsider got 404 `workspace_not_found`, and a signed-out visitor 401.

### ID-08 with part 2's events

- **Room events:** run 2's read stopped at the first 50 events, which held `idea.erased` ×2 and `idea.withdrawn` ×1 and no idea text or non-ID string. The room's `listEvents` has no cursor field: its next page starts after the last event's `seq`, and the script read a `next_cursor` that isn't there (part 1's 43 events fit one page, so it didn't show). The script is fixed and now also checks that `idea.erased`, `idea.withdrawn`, `idea.archived`, `idea.restored`, `idea.blocked` and `idea.unblocked` are all recorded. **That fix and that check haven't run on staging** (below).
- History (owner 48 Ideas events; member, guest and agents none), agent inboxes (no Ideas event) and notifications (IDs only; no `idea_submitted` to a non-triager) all passed with part 2's moves in them.

### Runs 1, 3 and 4

- **Run 1** (room `ws_d9ab8f1e375845ed8f57efb785925fb5`): 68 passed, 0 failed, 4 not run. The agent half of the block check didn't run, since the member couldn't consent an agent (403); run 2 added the controller. Cleaned up fully.
- **Runs 3 and 4**, with the events paging fixed, stopped at sign-up: staging's test sign-up allows 40 new people a day across all runs, and today's were used. Run 3 made one person (signed out, 200) and its own organization before stopping; run 4 made nothing. Each exited 1 with the harness failure and no check run.

### Owed

- A rerun once the sign-up allowance resets (its `retry-after` read about 12 hours at 04:57 UTC), to run the fixed room-events read and the six event types.

## What wasn't checked

- A person with the Coordinator preset as a triager wasn't in parts 1 and 2; [part 3](#part-3-a-person-coordinator-and-the-rerun-2026-12-15) checked it.
- Erasure, withdraw, archive and restore, blocks and recognition weren't in part 1; part 2 checked them. Part 2's fixed room-events read and its check of the six event types ran in part 3, which settles part 2's Owed item.
- Runner-paired agents' ideas ([ruling 84](spec/RULINGS.md#ruling-84)).
- Rewards (IR-01 to IR-04), which wait on `IDEA_REWARDS`.
- Worker logs (ID-08's log half).

## Part 3: a person Coordinator, and the rerun (2026-12-15)

Part 3 ran on 2026-12-15 from 17:10 to 17:14 UTC against the same staging hosts, with the script at `3c57ee2f` on main `2bbaa3ff` (PR 1267's merge). By then PR 1257 ([ruling 114](spec/RULINGS.md#ruling-114), as amended) was deployed: the owner or a human admin may make a member person of the room's own organization Coordinator through `setMemberAccess`. The whole script ran once, parts 1 and 2 included. That also ran part 2's Owed item: the fixed `listEvents` paging and the check of the six event types.

- **Sign-up allowance.** A try at 16:10 UTC was 429 with `retry-after: 3129`, and nothing ran. At 17:10 one sign-up answered 200; it was signed out (200) and the run started.
- **Two more people, eight in all.** The **Coordinator** joins the owner's organization as a member and the room as a member person. The **visitor** keeps their personal organization and joins the room as a member through a person invitation ([CROSS-ORG-PEOPLE.md](spec/CROSS-ORG-PEOPLE.md)). The script reads the visitor's test address from their own session only to address the invitation, and never prints it. The block runs after recognition and before ID-08, so ID-08's checks cover it too.

### Result

**78 passed, 0 failed, 3 not run.** Exit 0. Every clean-up step succeeded: the room was deleted (then 404), all four agents were disconnected (200) and all eight people were signed out (200).

| Check | Pass | Fail | Not run |
| --- | --- | --- | --- |
| ID-01 | 3 | 0 | 0 |
| ID-02 | 3 | 0 | 1 |
| ID-03 | 10 | 0 | 0 |
| ID-04 | 1 | 0 | 0 |
| ID-05 | 3 | 0 | 1 |
| ID-06 | 10 | 0 | 0 |
| ID-07 | 12 | 0 | 0 |
| ID-08 | 5 | 0 | 1 |
| erase | 7 | 0 | 0 |
| withdraw-archive | 6 | 0 | 0 |
| block | 5 | 0 | 0 |
| recognition | 2 | 0 | 0 |
| coordinator (new) | 8 | 0 | 0 |
| setup | 3 | 0 | 0 |

The three not run are the same as before: ID-02's new month, ID-05's committed rewards and ID-08's Worker logs.

| | ID |
| --- | --- |
| Room (deleted afterwards) | `ws_3252c66f54ff49aaa89c81c2af42bccf` |
| Am, member agent | `agt_081c90ebb953407d93ae1f1a55a9023d` |
| Ac, coordinator agent | `agt_e902804489da453aadc48e9cfc848c48` |
| Ag, guest agent | `agt_b6c0b54be64945a4af58b5daec6cdd3b` |
| Actl, the controller's agent | `agt_417a674fc1f3493cb905d66536dd4095` |

### A person Coordinator

- **Before.** The member person's inbox and their reject of someone else's idea were 403 `not_allowed`. A member setting their preset was 403 `not_allowed`.
- **Made Coordinator.** The owner's `setMemberAccess` with `preset: coordinator` answered 200, with role `member`, preset `coordinator` and tasks `coordinate`. The Coordinator changing their own preset was 403 `not_allowed`.
- **Triage.** The Coordinator read the inbox (200, holding both new ideas) and the guest's idea. They accepted the guest's idea into a new task: the Coordinator was its requester, and its `from_ideas` named the idea. They rejected the member's idea, and the member saw `rejected`.
- **Their own idea.** Reject and accept were each 403 `self_triage`.
- **Blocks.** The Coordinator's block of the guest and unblock of the member were each 403 `not_allowed`, and the guest stayed unblocked.
- **Another organization's person.** The visitor's invitation (200) and accept (200) put them in the room. Making them Coordinator was 403 `not_allowed` from both the owner and the admin. Making them Member was also 403 `not_allowed`, as amended. Their inbox was 403 `not_allowed`.
- **Back to Member.** The admin set it back (200, preset `member`, tasks `all_create`). Afterwards the Coordinator's inbox and their reject of a new idea were 403 `not_allowed`, and the idea stayed `new`. The guest's idea was 404 `idea_not_found` to them. Their own idea still read 200.

### ID-08 with every move

- **Room events.** 78 events were read across pages, so the paging fix worked on staging. All 12 Ideas event types appeared, including `idea.erased` ×2, `idea.withdrawn` ×1, `idea.archived` ×2, `idea.restored` ×2, `idea.blocked` ×3 and `idea.unblocked` ×3. None held idea text or a non-ID string. The six phase 1 moves were all recorded (missing: none).
- **History.** The owner saw 54 Ideas events. The member, the guest and the three agents saw none, and no idea's text appeared.
- **Agent inboxes.** No Ideas event reached an agent's inbox.
- **Notifications.** All held IDs only. No `idea_submitted` went to a non-triager.

### Sign-ups used

Nine of the day's 40: the 17:10 try and the run's eight people. Each was signed out.
