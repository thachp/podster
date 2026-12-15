# Task planning staging check (TP-01 to TP-12, and cycles)

This is the staging check for [TASK-PLANNING.md](spec/TASK-PLANNING.md#demo-fixture-and-acceptance-scenarios)'s acceptance checks TP-01 to TP-12, and for the room's cycles in [CYCLES.md](spec/CYCLES.md). Lists, the Board, the Timeline, the plan read (`getPlan`), `setTaskPlan`, `setPlanStart` and cycles are all merged; main was at `fadec0ed8be2087cdcad14e46bd23922d05aac5c` (PR 1270's merge) when this ran.

- **Date:** 2026-12-15. It ran three times; run 3, the one reported below, ended at about 20:56 UTC.
- **Staging:** `gateway-staging.podster.dev` for the API and MCP, and `app-staging.podster.dev` for the web app. This run didn't read the deployed version.
- **People and agents:** four new test people per run from staging's test sign-up: an owner, a member and a guest (all three in the owner's new organization) and an outsider. Nobody's real session or token was used. The sign-up secret was read from its file by name into the environment and never printed. Three agents connected through hosted MCP, all consented by the owner: **Aw**, a member doing the work; **Al**, a member limited to its own tasks (`setMemberAccess` with `tasks: own`); and **Ac**, a member with the Coordinator preset.
- **Sign-ups:** 12 of the limit of 14 (4 in each of three runs; the coordinator raised the limit from 10 to 14 for run 3). No sign-up was refused.
- **Script:** [`e2e/task-planning-staging.mjs`](../e2e/task-planning-staging.mjs), with its network-free parts in `e2e/task-planning-staging-lib.mjs`, checked by `e2e/task-planning-staging-selftest.mjs`. CI's selftests job doesn't run that self-test: adding it changes `.github/workflows/ci.yml`, which is the owner's to acknowledge. It's built on `e2e/lib.mjs` (`Person`, `Target`, `McpAgent`). A 429 on sign-up stops the run and prints only the status and `Retry-After`. Web checks used Playwright Chromium (headless; 1440×900, or 375×812 with reduced motion for TP-11) with `e2e/child-env.mjs`'s environment. Every task title, instruction, note and cycle name held a random marker; output carried only IDs, keys, statuses, codes, counts, dates and the names of markers found.
- **Switches:** none touched on the deployment. The room's own Cycles switch was turned on and off by the test owner in the test room.
- **No GitHub writes, deploys or cloud changes** were made. Both rooms were deleted (then 404), the agents disconnected (200) and the people signed out (200), in every run.

## The architect's decisions for this run (2026-12-15)

- Staging only, at most 10 new sign-ups (raised to 14 by the coordinator for a third run).
- TP-07 uses the spec's BIL-101 to BIL-108 example: 10 working days, two tied critical paths, never summed to 15 days.
- TP-06 and TP-10 need an outsider, a limited member and a guest.
- Playwright checks count for TP-01, TP-02 and TP-11, and TP-11's screen-reader part is not run.
- Cycles are switched on in the room's settings for the cycle checks (they're off by default), and the rooms are deleted at the end.

## How the rooms were set up

- **Billing**, named so its key prefix is `BIL` ([ruling 7](spec/RULINGS.md#ruling-7)). The fixture's BIL-101 to BIL-108 are its BIL-1 to BIL-8, made by the owner in that order, so the owner is requester and reviewer. Assignees: Aw for BIL-1 to 4 and BIL-6, the guest person for BIL-5, Al for BIL-7, nobody for BIL-8. Estimates and predecessors are the spec's table, and the start is 2026-11-02 in `America/New_York`. After the lifecycle, BIL-1 to 3 were approved, BIL-4 submitted, BIL-5 and 6 accepted, BIL-7 offered and BIL-8 open, as the spec's fixture says. A ninth task, BIL-9, was made and canceled for TP-05 and TP-08. BIL-8's title is long, for TP-11.
- **Overflow:** one task, canceled (TP-05's room with nothing active, and TP-09's predecessor from another room), then 51 more by the owner and one by the member, so the room holds 52 active tasks, more than the list's page of 50 (TP-06).
- Run 3's room IDs (deleted): Billing `ws_5fd82e7e6ec04473af5349393853dd43`, Overflow `ws_aa8af7693bb44e85a40956a806ef063b`. Agents (disconnected): `agt_9b078c18537f4b2b9d978600d6468f25` (Aw), `agt_8fbaf730b0de4c7b9399da5567b37338` (Al), `agt_de7b9cabc128488a84b7907448637a70` (Ac). The test people's IDs and the task IDs are in the run's local `e2e/results/task-planning.json`, which isn't committed.

## Result (run 3, the clean run)

**62 passed, 0 failed, 5 not run.** Exit 0, and every clean-up step succeeded. Every check gave the same verdict as in run 2 except TP-06's "guest removed while looking", which failed in run 2 on the script's own precondition and passed once that was fixed (below).

| Check | Pass | Fail | Not run | Notes |
| --- | --- | --- | --- | --- |
| TP-01 | 2 | 0 | 0 | Web |
| TP-02 | 4 | 0 | 0 | Web |
| TP-03 | 3 | 0 | 1 | Dirty draft and pending save: covered by web unit tests |
| TP-04 | 2 | 0 | 0 | |
| TP-05 | 2 | 0 | 0 | |
| TP-06 | 6 | 0 | 1 | Read failure: covered by web unit tests |
| TP-07 | 7 | 0 | 0 | |
| TP-08 | 5 | 0 | 2 | A loop can't reach the forecast; live forecast not built |
| TP-09 | 8 | 0 | 0 | |
| TP-10 | 6 | 0 | 0 | |
| TP-11 | 3 | 0 | 1 | Screen reader: not run, by the architect's decision |
| TP-12 | 3 | 0 | 0 | |
| Cycles | 8 | 0 | 0 | |
| Setup | 3 | 0 | 0 | |

### Earlier runs' failures and their causes

- **Run 1** stopped at the first task: `createTask` answered 400 `invalid_argument`, because staging sets `NEW_ROOMS_REQUIRE_DELIVERABLES` ([ruling 81](spec/RULINGS.md#ruling-81)'s addendum), so a new room requires a deliverable. That's the deployment working as configured. The script now sends `deliverable_types: ["note"]` on every task it makes. Run 1 had passed its setup and its empty-room TP-08 check, and cleaned up fully.
- **Run 2, TP-06 "a guest removed while looking":** the part that matters passed. After the owner removed the guest, the guest's plan read and task list were 403 `access_revoked`, with no title in either, and the reloaded page showed no task title. It failed only its precondition: before the removal the guest's page showed no task either. By then the cycle checks had turned the room's cycles back on, and the Cycle filter defaults to Current, which held no tasks (TASK-PLANNING.md: "Current (the default)"), so the page was correctly empty. The script now opens that page with `cycle=all`, and in run 3 the guest's page showed its task before the removal and none after: passed.

### Setup

- `setMemberAccess` gave Al `tasks: own` and Ac `tasks: coordinate`. The keys were BIL-1 to BIL-8, and the fixture's 7 edges and 8 estimates were stored (plan revision 8).

### TP-01: views, filter and selection in the URL (web)

- From `?view=board&review=mine`, the owner opened BIL-4 (submitted, the owner's review) from its card, then switched to Timeline and to List with the Sheet open, reloaded, went Back three times and Forward twice. Every step had the expected `view`, `review=mine` and `task`, exactly one Sheet (BIL-4's) when a task was selected and none when not.
- Every view showed the same filtered count, "0 of 1 completed · 0%".
- The view switch is pressed from the page itself (an element click), since the Sheet is modal and a pointer can't reach the header while it's open.

### TP-02: links, new tab, Escape, repeat selection, filtered away (web)

- A card is a real link to `?task=<id>`; opening it in a new tab opened the same task's one Sheet.
- Enter on the focused card opened the Sheet; Escape closed it, removed `task` from the URL and returned focus to the card.
- Choosing the selected task twice more left one Sheet.
- With BIL-1 (completed) open, choosing "Needs my review" kept its Sheet open and said it's outside the current filter; its card was gone, and on Escape focus fell back to `main-content`.

### TP-03: stale loads and versions

- BIL-4: changes requested on submission 1, then a second submission. Approving submission 1 was 409 `submission_mismatch`; the task stayed submitted at submission 2 with nothing approved.
- An edit at a stale task version was 409 `version_conflict` and changed nothing.
- Web: with BIL-1's read held back 6 seconds, BIL-2 was chosen; the Sheet showed only BIL-2, with BIL-1's late answer nowhere.
- **Not run:** a dirty draft and a pending save, which this script doesn't edit in the Sheet. Covered by `apps/web/components/sheet/target-sheet.test.tsx` and `task-sheet.test.tsx`.

### TP-04: states and stages

- The API held exactly the fixture's states (BIL-1 to 3 completed, BIL-4 submitted, BIL-5 and 6 accepted, BIL-7 offered, BIL-8 open).
- The Board showed Planned, Being built, Your review and Done in order, hid Canceled with "Canceled tasks hidden (1)", showed 3 "Blocked: waiting on" notes on cards, and had no draggable element.

### TP-05: progress

- With 3 approved of 8 active, the Board read "3 of 8 completed · 38%", the same with canceled tasks shown and a Canceled column.
- Overflow with only a canceled task read "No tasks in scope · 0 of 0 completed", with no percentage and no progress bar.

### TP-06: scope, pages and limited viewers

- A guest and the limited member agent each listed only their own task (BIL-5 and BIL-7), with no other title.
- Overflow (52 active): the first page held 50 with a `next_cursor`, the plan read was `complete`, and the web said "50 tasks loaded so far. There are more in this workroom." with "0 of 52 completed · 0%", the room's whole count from the plan read.
- Web: `review=mine` was labeled "Progress for filtered tasks", 0 of 1; the guest's page was labeled "Progress for tasks you can see", 0 of 1, with its own task and no other title.
- Access revoked mid-view: the guest's open Board showed its task; the owner removed the guest; the guest's plan read and task list were 403 `access_revoked` with no title, and the reloaded page showed no task title.
- **Not run:** a read failure, which staging can't produce on demand. Covered by `apps/web` `tasks-read.test.tsx` and `task-load-more.test.tsx`.

### TP-07: the fixture's baseline

- The owner's forecast: Baseline plan, Mon–Fri, begins 2026-11-02, finishes **2026-11-13**, **10 working days**; every span as the spec's table (BIL-6 from Nov 6 to Nov 11 over the weekend); **both tied critical paths**, `critical_paths_cut` false; BIL-8 one day of slack and not critical; nothing left out. The estimates sum to 15, and the duration isn't that.
- Ac's default `get_plan` carried the same forecast (decision 87).
- With the start's timezone set to `Pacific/Kiritimati` (UTC+14), `Pacific/Pago_Pago` (UTC−11) and back to New York, every date stayed the same.
- A Sunday start, 2026-11-01, was kept as entered, began Monday 2026-11-02, and finished the same.
- The owner and the Coordinator agent could set the start; the member and the guest were 403 `not_allowed`; an offset `+01:00` was 400 `invalid_argument`.
- Web: the Timeline said "Baseline plan", "Finishes Nov 13, 2026", 10 working days (never 15), "Critical paths: 2 tied paths" and `America/New_York`.

### TP-08: what withholds the forecast

- An empty room: `no_start` and `no_tasks`. Eight unestimated tasks with no start: `no_start` and `missing_estimates`, every task still listed.
- Erasing BIL-8's estimate gave exactly `missing_estimates`, naming no task, with the other 7 estimates kept; restoring it brought the forecast back.
- A canceled predecessor (BIL-9, linked to BIL-8, then canceled) gave `canceled_predecessor` with the edge kept; removing the link brought the forecast back unchanged.
- **Not run:** a loop reaching the forecast, since the API refuses a loop at write (TP-09); covered by `crates/core/src/baseline.rs`'s tests. Unknown waits and stale remaining work, since the live remaining-work forecast isn't built (decision 68's later step).

### TP-09: refused edges, conflicts, replays and the record

- Self-link and duplicate predecessors 400 `invalid_argument`; a predecessor in another room 404 `task_not_found`; a loop 409 `dependency_cycle`; a stale plan revision 409 `plan_conflict`. After them the revision, edges and estimates were unchanged.
- The same write sent twice with one idempotency key gave the identical answer and moved the revision once.
- A member couldn't plan the owner's task (403 `not_allowed`) but planned one it requested (Overflow); the Coordinator agent could plan the owner's task.
- The room's events held exactly one `task.plan_changed` per change made (14), none for refusals or the replay, with no title; the member's history showed them and the guest's didn't.

### TP-10: restricted viewers and authority

- The guest's and the limited agent's plans: `complete` false, no revision or start, one task, no edges, and none of the hidden tasks' IDs, keys or titles (each one's predecessor is hidden from it). Both got the identical not-available forecast.
- The outsider: 404 `workspace_not_found` to read and to write. Signed out: 401. An agent's token on the person route: 401. A session cookie on the gateway's `/v1` agent path: 404.
- Forged inputs: `?scope=all` 400 `invalid_argument`; role headers left the guest limited; extra tool arguments to `get_plan` were refused.
- The guest's plan edit on its own task, and the limited agent's plan and start edits, were refused `not_allowed`, and the revision didn't move.

### TP-11: a phone, the keyboard, a long title (web)

- At 375 px with reduced motion, Board, List and Timeline each measured 375 of 375 wide: no page-wide sideways scroll. The Timeline showed its plan table, and BIL-8's long title showed.
- All 8 fixture tasks had their own link on the List.
- Tabbing from the main content reached a task link that matched `:focus-visible` with a ring, and Enter opened that task.
- **Not run:** the screen-reader part, by the architect's decision.

### TP-12: approval refreshes every view

- With the Board open at "2 of 8 completed · 25%", the owner approved BIL-3's exact submission 1, and sent the same request again with the same key (an uncertain save): both 200, completed once, the same version.
- Board, List and Timeline then each read "3 of 8 completed · 38%".
- The forecast was unchanged by approvals: same finish, and its plan revision equals the room's.

### Cycles

- Off by default: the room said `cycles_enabled: false`, `getCycles` answered only `{ enabled: false }`, and a create, the cycle filter and the agent's `create_cycle` were 409 `cycles_off`.
- A member couldn't switch them on (403 `not_allowed`); the owner did.
- The owner and the Coordinator agent added cycles; an overlap was 409 `cycle_overlap` naming the other cycle; the limited agent was refused.
- Three tasks went into the first cycle; the filter listed exactly them; the cycle was `past` and `unsettled`; the guest couldn't move a task (403).
- Ending it with `move` moved 3 tasks to the second cycle and changed nothing else on them (status, version, assignee).
- Cycles didn't touch the plan: same revision, same baseline.
- Web: the page showed a Cycle filter, and All still read "3 of 8 completed · 38%", with the cycle named on the List.
- Switching off hid cycles (and `cycle_id` on tasks); switching on brought each task's cycle back.

## What this didn't cover

- The deployed version wasn't read; the result is for whatever staging ran on 2026-12-15.
- A dirty draft, pending save and read failure in the web (unit tests cover them), a loop reaching the forecast (core tests), the live forecast (not built) and a screen reader (not run).
- Worker logs weren't read (that needs Cloudflare access).
