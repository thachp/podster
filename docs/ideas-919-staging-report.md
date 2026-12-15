# Issue 919 Ideas staging check (phase 1, slice I7)

This is the staging check for [issue 919](https://github.com/thachp/podster/issues/919)'s Ideas, phase 1, against the acceptance checks ID-01 to ID-08 in [IDEAS.md section 12](spec/IDEAS.md#12-slice-plan). Slices I1 to I6 are merged, and main was at `3f37dff9` (PR 1248's merge) when this ran. Rewards (phase 2, IR-01 to IR-04) are out of scope.

- **Date:** 2026-12-15, at about 01:00 to 01:25 UTC.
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

## What wasn't checked

- A person with the Coordinator preset as a triager (API tests only, above).
- Erasure, withdraw, archive and restore, blocks and recognition: phase 1 has them, but ID-01 to ID-08 don't name them, so this run didn't exercise them; they're in `apps/api/test/ideas.spec.ts`.
- Runner-paired agents' ideas ([ruling 84](spec/RULINGS.md#ruling-84)).
- Rewards (IR-01 to IR-04), which wait on `IDEA_REWARDS`.
- Worker logs (ID-08's log half).
