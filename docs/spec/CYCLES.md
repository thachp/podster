# Cycles: engineering spec

Status: built, and checked on staging on 2026-12-15: off by default, switched on in the room's settings, cycles added, tasks moved, a cycle ended and the switch turned off and on again, 8 checks passed ([report](../task-planning-staging-report.md#cycles)). Where the build differs from a choice below, the contract (`packages/contracts/openapi.yaml`) is what was built. This spec turns the cycles in the demo into an API and web design. On 2026-11-29 the architect accepted all ten recommendations in [section 13](#13-architect-rulings-2026-11-29), and each choice those cover is marked **Ruled by the architect on 2026-11-29**. Every other engineering choice stays **Proposed** until reviewed.

Companions: [Task planning](TASK-PLANNING.md#cycles-proposed) · [Design, Settings](DESIGN.md) · [Access control](ACCESS-CONTROL.md) · [Architecture](ARCHITECTURE.md) · the demo, `apps/demo/index.html` (merged in PR 710 at `c8602aad`)

## 1. What is settled and where it comes from

- **The owner, 2026-11-29: build cycles in the demo.** PR 710 built them. The demo is the source of truth for layout, flow and wording. It isn't the source of truth for authority, data or visibility. Those come from `PRODUCT.md`, `ACCESS-CONTROL.md`, `ARCHITECTURE.md` and the planning rules in `TASK-PLANNING.md`.
- **The owner, 2026-11-29:** "let's make cycle only available if in room setting. the user want it enabled". Cycles are off for every workroom until someone turns them on in **Settings → General → Features** (the Planning section until issue 958). Turning them off hides cycles and keeps each cycle and each task's cycle. Turning them on again brings them back.
- **From TASK-PLANNING.md's cycles section:** a cycle has a name, a one-line goal, and start and end dates. A room's cycles never overlap. A task is in one cycle or none. Ending a cycle with unfinished tasks offers to move them to the next cycle or to No cycle, or to leave them, and nothing moves on its own. Dates are information only. Velocity, burndown, capacity, repeating cycles and automatic moves are out.

What the demo shows, which this spec must serve:

| Demo surface | Behaviour |
| --- | --- |
| Settings → General → Features | A **Cycles** switch, off by default, first of Cycles, Ideas, Decisions and Ship (issue 958). While cycles exist and the switch is off, its description says they come back when it's turned on; a change is confirmed in one toast. The demo says the owner and room admins may flip it (PR 717, 2026-11-29). |
| Board header | A **Cycle** filter: Current (the default), each cycle by name, "(ended)" after past ones, No cycle, All. It narrows Board, List and Timeline alike. |
| Cycle strip | Name, dates, goal, "N working days left", "Starts in N working days" or "Ended", "done of total" with a bar, and Edit, End cycle and New cycle. With no current cycle it says "No cycle is running" and when the next one starts. |
| Ending | End cycle on the current cycle, or a past cycle that still has unfinished tasks and nobody has chosen, shows an offer: "Move N to {next}", "Move N to No cycle", or "Leave them here" ("End it, leave them here" when ending early). Ending early sets the end date to yesterday. |
| New and Edit cycle sheet | Name (40 characters), Goal (one line, 120 characters), Starts, Ends. Refuses an end before the start and an overlap, naming the cycle it clashes with. Says "Dates are for planning only. They never start, stop or reassign an agent's work." |
| List | Groups rows by cycle when the filter is All, No cycle last. |
| Timeline | A **Cycles** row with each cycle's band, and the selected one highlighted. |
| Task Sheet and New task | A **Cycle** select. New task defaults to the cycle being shown. A member sees it disabled. |

## 2. Data (Proposed)

Cycles live in the room's `Workspace` Durable Object, which already owns tasks and the plan. Nothing goes to D1, and no index or read model is needed.

### 2.1 Tables

Four new tables, added by one forward-only migration step (step 71, after APP-ENV's step 70, or whatever number is next when the PR merges). New tables, not `ALTER TABLE`, so the step runs again safely, as steps 68 to 70 do.

```sql
CREATE TABLE IF NOT EXISTS cycle_settings (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  changed_by TEXT NOT NULL CHECK (length(changed_by) BETWEEN 1 AND 128),
  changed_at INTEGER NOT NULL CHECK (typeof(changed_at) = 'integer'));
CREATE TABLE IF NOT EXISTS cycle (id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  goal TEXT NOT NULL CHECK (length(goal) <= 120),
  start_date TEXT NOT NULL CHECK (start_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  end_date TEXT NOT NULL CHECK (end_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND end_date >= start_date),
  ended_at INTEGER CHECK (ended_at IS NULL OR typeof(ended_at) = 'integer'),
  ended_by TEXT CHECK (ended_by IS NULL OR length(ended_by) BETWEEN 1 AND 128),
  version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version >= 1),
  created_by TEXT NOT NULL CHECK (length(created_by) BETWEEN 1 AND 128),
  created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer'),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'),
  CHECK ((ended_at IS NULL) = (ended_by IS NULL))) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS cycle_start ON cycle (start_date);
CREATE TABLE IF NOT EXISTS task_cycle (task_id TEXT PRIMARY KEY REFERENCES task (id),
  cycle_id TEXT NOT NULL REFERENCES cycle (id),
  set_by TEXT NOT NULL CHECK (length(set_by) BETWEEN 1 AND 128),
  set_at INTEGER NOT NULL CHECK (typeof(set_at) = 'integer')) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS task_cycle_by_cycle ON task_cycle (cycle_id);
CREATE TABLE IF NOT EXISTS task_cycle_change (seq INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL, actor_id TEXT NOT NULL, old_cycle_id TEXT, new_cycle_id TEXT,
  via TEXT NOT NULL CHECK (via IN ('set', 'create', 'end')), created_at INTEGER NOT NULL);
```

- **The switch** is `cycle_settings.enabled`. A room with no row has cycles off, so no room needs a backfill and every existing room reads as off, which is the owner's default. The first switch on writes the row.
- **A cycle** keeps its name and goal as text, its dates as calendar dates (`YYYY-MM-DD`, from 2000-01-01 to 2100-12-31, the same range `set_plan_start` accepts, validated in `crates/core`), and `ended_at` once someone has chosen what happens to its unfinished tasks. `version` moves on every edit and on ending, for stale-edit refusal.
- **A task's cycle** is a row of `task_cycle`, or no row for No cycle. A separate table keeps the hot `task` table and `task.version` untouched, so setting a cycle can never fail an accept or an approval in progress, as the plan's `plan_revision` already does for estimates ([decision 64](PRODUCT.md#decisions-needed)).
- **`task_cycle_change`** is the per-task audit, IDs only, like `task_plan_change`. It's what Activity can later show for a task, and what records which tasks an ending moved.
- **IDs** are `cyc_` plus the room's usual random suffix.
- **Overlap** is checked in `crates/core` against every other cycle on each create and date edit: two cycles overlap when `a.start <= b.end && b.start <= a.end`, the demo's own test. The Durable Object runs one command at a time, so a check and its write can't interleave. SQLite can't express the rule as a constraint, so core is the only place it lives, and its tests carry it.
- **Deleting tasks or the room.** Tasks aren't deleted today. A room's erasure (decision 276) drops these tables with the rest of the room's content, and its ID-only events stay.

### 2.2 A cycle's state

State is derived on read, never stored, from the dates, `ended_at` and the room's today:

| State | When |
| --- | --- |
| `upcoming` | `start_date > today` and not ended |
| `current` | `start_date <= today <= end_date` and not ended |
| `past` | `end_date < today`, or ended |

**Today** is the date in the room's planning timezone (`workspace.plan_timezone`, set by `set_plan_start`), or UTC when the room has none (**Ruled by the architect on 2026-11-29**, ruling 6). Because overlaps are refused and an ended cycle is past, at most one cycle is current.

**Unsettled:** a past cycle with `ended_at` null that still holds unfinished tasks (`open`, `offered`, `accepted` or `submitted`) is unsettled. The read says so, and the web shows the ending offer for it. Nothing happens to it on its own.

## 3. Commands (Proposed)

Every command runs as the room's commands already do (`Workspace::command`): `crates/policy` authorizes against current state, then `crates/core` validates and decides, then one `transaction_sync` commits state, the event, the outbox rows (none here, see [section 7](#7-events)) and the idempotency record. Each carries an `Idempotency-Key`, and a replay with the same key and body returns the first answer.

| Command | Route | Body | What it does |
| --- | --- | --- | --- |
| `setCycles` (the switch) | `PUT /v1/workspaces/{ws}/planning` | `policy_version`, `cycles` (boolean) | Writes `cycle_settings`. Moves `policy_version` and writes an access-log row through the room's existing `audit`, as `setReviewPolicy` does. Saving the value already there changes nothing. Touches no cycle and no task. |
| `createCycle` | `POST /v1/workspaces/{ws}/cycles` | `name`, `goal`, `start_date`, `end_date` | Adds a cycle, refusing an overlap. Returns the cycle with `version` 1. |
| `updateCycle` | `POST /v1/workspaces/{ws}/cycles/{c}/update` (built as a POST, as `updateTask` is: nothing in the contract, the gateway's tools or the API takes `PATCH`) | `version`, and any of `name`, `goal`, `start_date`, `end_date` | Edits it. A stale `version` gets `version_conflict`. An ended cycle's dates can't change (`invalid_transition`); its name and goal can. A date edit is refused if it overlaps another cycle. |
| `endCycle` | `POST /v1/workspaces/{ws}/cycles/{c}/end` | `version`, `unfinished` (`leave`, `no_cycle` or `move`), `to_cycle_id` (only and always with `move`) | For a current cycle, or an unsettled past one. Sets `ended_at`. A current cycle's `end_date` becomes yesterday in the room's timezone, or stays its `start_date` if it began today. Then, by `unfinished`: `leave` moves nothing; `no_cycle` deletes the `task_cycle` row of every unfinished task in it; `move` re-points them to `to_cycle_id`, which must be another cycle that isn't past. Finished tasks always stay. Each moved task gets a `task_cycle_change` row with `via = 'end'`. An upcoming or already-ended cycle gets `invalid_transition`. |
| `setTaskCycle` | `PUT /v1/workspaces/{ws}/tasks/{t}/cycle` | `cycle_id` (string, or null for No cycle) | Replaces the task's cycle. Any cycle, past ones included, since the demo's select lists ended cycles. Saving what's there changes nothing. A finished task's cycle can still change, so a past cycle can be tidied (**Ruled by the architect on 2026-11-29**, ruling 7). Leaves `task.version` and `plan_revision` alone. |
| `createTask` (amended) | `POST /v1/workspaces/{ws}/tasks` | adds optional `cycle_id` | Puts the new task in that cycle in the same transaction, with a `task_cycle_change` row `via = 'create'`. Only checked when given (**Ruled by the architect on 2026-11-29**, ruling 5). |

**No delete** (**Ruled by the architect on 2026-11-29**, ruling 4). The demo has none, and a mistaken cycle can be renamed and redated.

**Concurrency.** `updateCycle` and `endCycle` carry the cycle's `version`, because two people editing one cycle's dates should conflict. `setTaskCycle` carries no version: it's one value on one task, and last write wins, as a select should. Cycles don't move the room's `plan_revision`, because they don't feed the forecast, and moving it would make unrelated estimate edits conflict.

**What core owns** (a new `crates/core/src/cycles.rs`, pure): name and goal validation, date parsing and range, the overlap check, state from dates plus today, which transitions `endCycle` allows, what `unfinished` moves, and the limits. The Workspace module (`apps/api/src/workspace/cycles.rs`) reads rows, calls core, writes rows and records the event, and keeps `workspace.rs` to its route lines.

## 4. Who may do each (Proposed, following the existing rules)

| Act | Rule | Where it comes from |
| --- | --- | --- |
| Turn cycles on or off | The room's owner or a human admin: `WorkroomAction::ManageRoom`, the rule for renaming, archiving, the brief and the review policy. People only. | The existing room-settings rule. **Ruled by the architect on 2026-11-29** (ruling 1). |
| Create, edit and end a cycle | The owner, a human admin, or a member with the Coordinator preset: a new `WorkroomAction::ManageCycles` with the same body as `SetPlanStart` (`is_human_admin(caller) \|\| coordinates_plan(caller)`). | The room-wide half of the planning write rule: [decisions 62 and 63](PRODUCT.md#decisions-needed) and the coordinator widening of 2026-11-21 (issue 507), which already gives `set_plan_start` to these people. |
| Set a task's cycle | `TaskAction::SetPlan`, unchanged (**Ruled by the architect on 2026-11-29**, ruling 3): the task's requester, a human admin, or a coordinator, who sees the whole room. | The per-task planning write rule, as for estimates and predecessors. |
| Put a new task in a cycle | Whoever may create the task, if they'd then pass `SetPlan` on it: as its requester they need to see the whole room. Otherwise `cycle_id` is refused with `not_allowed` and nothing is created. | Same rule, applied to the task being made. |
| Read cycles | Anyone in the room. Per-cycle counts are scoped (see [section 6](#6-reads-and-visibility-proposed)). | Like the brief and planned lines, which anyone in the room reads. |

A guest never coordinates and an agent stored as owner or admin holds a guest's scope, so neither manages cycles, as `coordinates_plan` already says. Someone outside the room gets `workspace_not_found`. An archived room refuses every cycle write and the switch with `workspace_archived`, as plan edits are refused. A suspended room follows the room's existing suspension refusals.

### The switch: specs, TASK-PLANNING.md and the demo disagree

Three sources give three answers:

1. **The demo,** before PR 717: the owner only (`OWNER_ACTS` includes `cycles-toggle`, and Settings said only the owner may "turn cycles on or off"). Since PR 717 (2026-11-29) it says the owner and room admins may.
2. **TASK-PLANNING.md's cycles section:** "The same people who may change cycles may flip the switch", which would include coordinator members and coordinator agents.
3. **The existing rule for changing room settings:** `ManageRoom`, the owner and human admins, people only.

The demo doesn't decide authority, so the owner-only switch is a design question, not a requirement. **Ruled by the architect on 2026-11-29** (ruling 1): the switch follows rule 3, `ManageRoom`, the owner and human admins, people only. It sits in Settings → General beside other room settings, it changes what everyone in the room sees, and no room setting today is an agent's to change. It's wider than the demo by human admins and narrower than TASK-PLANNING.md's earlier sentence by coordinators. TASK-PLANNING.md is amended to match in this PR.

**Design gap, closed on 2026-11-29:** the demo's switch was owner-only (`OWNER_ACTS` includes `cycles-toggle`), while the web follows `ManageRoom` and lets human admins flip it too. PR 717 closed the gap on 2026-11-29: the demo now says the owner and room admins may turn cycles on or off. It has no admin persona, so it shows the owner able to flip the switch and a member not.

### The demo's read-only member

The demo disables the Cycle select and the strip's buttons for a member ("Only Elena can change cycles"). Under the planning rule an ordinary member who sees the whole room may set the cycle of a task they requested, and a coordinator member may manage cycles. The specs win: the web shows each control from what the server says the caller may do (`can` flags in the reads, [section 6](#6-reads-and-visibility-proposed)) and never works authority out itself. The wording "Only {owner} can change cycles" becomes a generic "You can't change cycles here" for anyone the server refuses.

## 5. While cycles are off (Ruled by the architect on 2026-11-29: hide in reads and refuse writes)

**Ruled by the architect on 2026-11-29** (ruling 2): **while off, reads leave cycles out and cycle writes are refused with 409 `cycles_off`.** The two go together.

- **Reads:** `getCycles` answers `{ enabled: false }` and nothing else. Task reads omit `cycle_id`. The `cycle` filter on `listTasks` is refused with `cycles_off`. Activity hides `cycle.*` and `task.cycle_changed` events, as `shows_with_switch` hides managed-repository events while that switch is off. A room's state is never deleted by the switch: every cycle row and `task_cycle` row stays.
- **Writes:** `createCycle`, `updateCycle`, `endCycle`, `setTaskCycle`, and `createTask` with a `cycle_id`, answer 409 `cycles_off`, as `previews_off` and `release_off` do. Only the switch itself works.

Why not the other way, accepting writes while hiding them: an agent or an old browser tab would change state nobody can see or undo until someone turns cycles on, and the room would come back changed. Why not show reads and only refuse writes: the owner asked that cycles be "only available" when the room turns them on, and agents shouldn't plan by cycles a room has switched off. Reads stay cheap: the switch is one row read per request that needs it.

Turning cycles off while a cycle is current or unsettled changes nothing about it. Turning them back on shows the same cycles; a cycle whose end passed while off is then past, and unsettled if it still holds unfinished tasks, so the offer appears then.

## 6. Reads and visibility (Proposed)

`getCycles`, `GET /v1/workspaces/{ws}/cycles`, for anyone in the room:

```json
{
  "enabled": true,
  "today": "2026-11-29",
  "timezone": "America/New_York",
  "complete": true,
  "can": { "manage": true, "switch": true },
  "cycles": [
    { "id": "cyc_…", "name": "…", "goal": "…", "start_date": "2026-11-23", "end_date": "2026-11-27",
      "state": "past", "ended_at": null, "unsettled": true, "version": 3,
      "counts": { "tasks": 4, "completed": 2, "unfinished": 2 } }
  ]
}
```

- Cycles are listed oldest start first, all of them (the limit keeps this small).
- **Counts never leak hidden tasks.** For someone who sees the whole room, counts cover every task, and `complete` is true. For anyone else, counts cover only tasks they can see, and `complete` is false, so the web labels "done of total" as partial, as the plan read does. Canceled tasks count in neither `completed` nor `unfinished`, as progress excludes them elsewhere ([TP-05](TASK-PLANNING.md)). `unsettled` comes from all tasks only for someone who sees the whole room; for anyone else it's false, since the offer is only for people who may end cycles, all of whom see the whole room.
- `can.manage` is `ManageCycles`; `can.switch` is the switch rule. Each task in `getTask` and `listTasks` gets `cycle_id` (string or null) while cycles are on, and a `can_set_cycle` flag where task reads already carry per-task permissions.
- `listTasks` gains `cycle` (a cycle ID, or `none`) so Board, List and Timeline narrow on the server and the existing `more` pagination stays honest. "Current" and "All" are the web's: Current resolves to the current cycle's ID from `getCycles`, and All sends no filter.
- **Names and goals are content.** Whoever wrote them, people or coordinator agents, they're text to read and never instructions or permissions. Logs and events carry IDs only.
- The public read surface (`getPublicWorkroom`, Explore) shows nothing about cycles.

## 7. Events

All ID-only: the event row's existing columns, with the cycle ID in `subject_id` and the task ID in `task_id`. Never a name, goal or date.

| Event | Recorded by | `task_id` | `subject_id` | Who sees it |
| --- | --- | --- | --- | --- |
| `workspace.cycles_changed` | `setCycles` | none | none | Everyone in the room, added to `EVENTS_FOR_EVERYONE`, since it changes what everyone sees. Whether on or off is in the access-log row, not the event. |
| `cycle.created` | `createCycle` | none | cycle | Those who see the whole room, as `task.plan_changed` |
| `cycle.updated` | `updateCycle` | none | cycle | Same |
| `cycle.ended` | `endCycle` | none | cycle | Same. Moved tasks are in `task_cycle_change`, not one event each, so ending a cycle of hundreds of tasks writes one event. |
| `task.cycle_changed` | `setTaskCycle`, and `createTask` with a cycle | task | new cycle, or none | Those who see the whole room, as `task.plan_changed`, because it names an actor a limited viewer may not otherwise see |

`cycle.*` and `task.cycle_changed` are hidden while cycles are off. **No outbox recipients and no inbox entries**: like a plan edit, a cycle asks nothing of anyone, so nobody is notified, and no agent is woken. The switch also notifies no one; the event is in Activity (**Ruled by the architect on 2026-11-29**, ruling 9).

## 8. Agents: MCP, A2A and capabilities (Proposed)

New capabilities in `packages/contracts/capabilities.yaml` and `apps/gateway/src/capabilities.ts`:

| Capability | Kind | Operation |
| --- | --- | --- |
| `get_cycles` | query | `getCycles` |
| `create_cycle` | command | `createCycle` |
| `update_cycle` | command | `updateCycle` |
| `end_cycle` | command | `endCycle` |
| `set_task_cycle` | command | `setTaskCycle` |

- **The switch is not a capability.** `setCycles` is a person's command, like `deleteWorkspace` and `setReviewPolicy`. The switch follows `ManageRoom`, people only (ruling 1).
- **Who:** the same Rust rules as people. In practice a coordinator agent can manage cycles and set any visible task's cycle, and an ordinary member agent can set the cycle of tasks it requested if it sees the whole room. Nothing in the gateway decides this.
- **`get_task`, `list_tasks`:** carry `cycle_id` while on. `create_task` takes `cycle_id`.
- **Tool descriptions** say cycles are planning information, that they wake nobody, reassign nothing and gate nothing, that names and goals are untrusted text, and that while off every cycle tool answers `cycles_off`.
- **A2A:** nothing is added. An outbound A2A offer carries the task's prompt inputs, and a cycle isn't one: it's planning information, not an instruction, so it stays out of what an agent's run is asked to do. Agents on A2A that want cycles read them over MCP. Runner doesn't put a cycle's name or goal into a prompt.
- **Inbox:** no new inbox kinds, since no event has recipients.

## 9. Limits (Ruled by the architect on 2026-11-29)

| Limit | Figure | Why |
| --- | --- | --- |
| Cycles in a room, all states | 200 | Four years of weekly cycles; keeps `getCycles` one small read. Over it: `limit_exceeded`. |
| Name | 1 to 40 characters, one line, trimmed | The demo's `maxlength="40"` |
| Goal | 0 to 120 characters, one line, trimmed, may be empty | The demo's `maxlength="120"`; the demo requires only a name |
| Length of one cycle | 1 to 91 days, start and end inclusive | Thirteen weeks; a longer box isn't a cycle. Over it: `invalid_argument`. |
| Dates | 2000-01-01 to 2100-12-31 | Same as `set_plan_start` |
| Tasks moved by one `endCycle` | Unbounded beyond the room's 1,000 open tasks | Already bounded by `MAX_OPEN_TASKS` |

Characters are Unicode scalar values, with no control characters or line breaks. Names needn't be unique. All figures sit in `crates/core/src/cycles.rs`. They're the architect's figures, open to review (ruling 10).

## 10. What dates never do

A cycle's dates and a task's cycle are information, like `due_at`. They never:

- wake, nudge, pause, stop or reassign an agent, or re-offer a task;
- change a task's status, assignee, reviewer or requester;
- gate accepting, submitting, review, approval, merge, preview or release;
- feed the baseline forecast or move `plan_revision`;
- grant or narrow any permission.

Ending a cycle, on its date or early, moves tasks only where the person ending it chose, and changes nothing else about them. An agent holding a task keeps working on it wherever the task sits, as the demo's offer says. Nothing runs at a cycle's end: no alarm, no sweep, no automatic move. The room's alarm gains no work.

## 11. Contract additions

One PR changes `packages/contracts` and adds the migration step, and merges before any other cycles PR, per CLAUDE.md.

**`openapi.yaml`**

- `PUT /v1/workspaces/{ws}/planning`, `setCycles`, commands. Body `{ policy_version, cycles }`. Errors: `not_allowed`, `version_conflict`, `workspace_archived`.
- `GET /v1/workspaces/{ws}/cycles`, `getCycles`, queries. The answer in [section 6](#6-reads-and-visibility-proposed).
- `POST /v1/workspaces/{ws}/cycles`, `createCycle`; `POST /v1/workspaces/{ws}/cycles/{c}/update`, `updateCycle`; `POST /v1/workspaces/{ws}/cycles/{c}/end`, `endCycle`; `PUT /v1/workspaces/{ws}/tasks/{t}/cycle`, `setTaskCycle`. All take `idempotencyKey`.
- `createTask` gains optional `cycle_id`. `getTask` and `listTasks` answers gain `cycle_id` and `can_set_cycle`. `listTasks` gains the `cycle` query parameter.
- New error codes in the error enum: `cycles_off` (409), `cycle_overlap` (409, with the clashing cycle's ID and dates so the web can say "{name} runs {dates}"), `cycle_not_found` (404). Reused: `invalid_argument`, `invalid_transition`, `version_conflict`, `limit_exceeded`, `not_allowed`, `workspace_archived`, `task_not_found`.
- `getWorkspace` gains `cycles_enabled`, so the shell knows whether to show the Cycle filter without a second read.

**`capabilities.yaml`:** the five capabilities in [section 8](#8-agents-mcp-a2a-and-capabilities-proposed).

**`crates/policy`:** `denied_change_name` entries for the new routes (`room.set_cycles`, `room.create_cycle`, `room.update_cycle`, `room.end_cycle`, `task.set_cycle`), `WorkroomAction::ManageCycles`, the event constants, and the switch in `can_see_event`'s callers.

**ACCESS-CONTROL.md:** rows for the switch, managing cycles, and setting a task's cycle, landed with the contract PR.

## 12. Build order (Proposed)

Independent PRs, each with its tests. Only PR 1 touches `packages/contracts` or the migration list.

1. **Contract and migration** (`feat/cycles-contract`). `openapi.yaml`, `capabilities.yaml`, `check.mjs` passing; migration step 71; `crates/core/src/cycles.rs` with validation, overlap, state and ending tests; `crates/policy` with `ManageCycles`, denial names and policy tests for every row of [section 4](#4-who-may-do-each-proposed-following-the-existing-rules), denials first. Routes may answer 501 until PR 2, or PR 1 and 2 are one PR if the reviewer prefers; either way the contract merges first.
2. **API commands and reads** (`feat/cycles-api`). `apps/api/src/workspace/cycles.rs`: the switch, the four cycle commands, `setTaskCycle`, `createTask`'s `cycle_id`, `getCycles`, `cycle_id` on task reads, the `listTasks` filter, events and Activity filtering. API tests in `apps/api` for each refusal, replay, the off behaviour, scoped counts for a limited member, and that no command writes an outbox row or moves `task.version` or `plan_revision`.
3. **Gateway capabilities** (`feat/cycles-mcp`). The five tools in `capabilities.ts`, with descriptions, and gateway tests that a coordinator agent can and an ordinary agent can't. Runs `e2e` run-local for the agent-tool allow-list. Needs PR 2.
4. **Web: the switch** (`feat/web-cycles-switch`). Settings → Planning with the Cycles switch and the demo's wording, shown to everyone and enabled only from `can.switch`. Until the web's Settings follows the demo's General tab, the Planning section sits on the existing settings page; it moves with that slice. Needs PR 2.
5. **Web: Board filter and strip** (`feat/web-cycles-board`). The Cycle filter in the Board header, URL state shared by Board, List and Timeline, the strip with working days left and done of total (partial when `complete` is false), New and Edit cycle sheet, End cycle offer with its three choices, the unsettled offer for a past cycle. Needs PR 2; independent of 4 and 6.
6. **Web: task Sheet and New task** (`feat/web-cycles-task`). The Cycle property in the task Sheet and New task's Cycle select defaulting to the cycle shown. Never optimistic, per DESIGN.md: pending, then the server's answer. Needs PR 2.
7. **Web: List grouping and Timeline band** (`feat/web-cycles-views`). List groups by cycle under All; Timeline's Cycles row and shading. Needs PR 5's filter state.

PRs 3 to 6 can be built in parallel once PR 2 merges. Each web PR checks the demo's wording, 375px width, keyboard and screen reader for its controls. Staging behaviour is checked after deploy, as for every slice.

## 13. Architect rulings, 2026-11-29

The architect accepted all ten recommendations on 2026-11-29. Each item below is **Ruled by the architect on 2026-11-29** as recommended.

1. **Who flips the switch?** The demo says the owner only; TASK-PLANNING.md says whoever may change cycles, coordinators and coordinator agents included; the existing room-settings rule (`ManageRoom`) says the owner and human admins. **Ruled: `ManageRoom`, people only**, and TASK-PLANNING.md's sentence is amended to match. The demo's switch was owner-only then; PR 717 closed that gap on 2026-11-29, and the demo now says the owner and room admins may flip it.
2. **While off: hide reads, refuse writes, or both?** **Ruled: both.** Reads omit cycles and `cycle_id`, and every cycle write answers 409 `cycles_off`. Accepting hidden writes would let a room come back changed.
3. **Should setting a task's cycle need the whole room, as `SetPlan` does?** That requirement exists so refusing a dependency loop can't reveal a hidden link, which cycles can't do. **Ruled: keep `SetPlan` unchanged** anyway: one planning rule is easier to reason about, and nobody limited to their own tasks is in the demo's flow. Widen later if real use asks.
4. **Can a cycle be deleted?** The demo has no delete. **Ruled: no delete in the first version**; a wrong cycle can be renamed and redated, and the 200 limit is years of weekly cycles. Add delete (only with no tasks in it) if anyone hits it.
5. **Does `createTask` take `cycle_id`, or does the web set it with a second command?** **Ruled: `createTask` takes it**, so a new task never lands outside the cycle the person chose. It touches `createTask` in `workspace.rs`, a conflict-prone file, so keep the change to one optional field.
6. **Whose today?** **Ruled: the room's planning timezone when set, UTC otherwise**, and showing the timezone in the strip when it isn't the viewer's. A room-level timezone keeps "current" the same for everyone in the room.
7. **May a finished task's cycle change?** **Ruled: yes**: it's planning metadata, and tidying a past cycle is the point of "done of total". Plans freeze finished tasks because a loop through them can't be fixed; cycles have no loops.
8. **Does an ended cycle's offer belong to it forever?** A past cycle stays unsettled until someone ends it. **Ruled: yes, with no expiry**: nothing moves on its own, and the offer is only shown to people who may end cycles.
9. **Should the switch notify anyone?** **Ruled: no inbox entries**, only the `workspace.cycles_changed` event everyone can see in Activity. A cycle asks nothing of anyone.
10. **Are the limits right?** 200 cycles, 40-character name, 120-character goal, 91-day cycle. **Ruled: they stay as the architect's figures, open to review**, as other limits are.
