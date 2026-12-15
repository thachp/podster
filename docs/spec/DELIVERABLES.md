# Deliverables: what a task asks its contributor to hand in

Status: **Proposed.** A design for [issue #977](https://github.com/thachp/podster/issues/977), written on 2026-12-05 so the architect can rule before anything is built. **Nothing is built,** and nothing here changes a contract, a migration or a cloud resource. Each rule is marked as one of:
**Built status, 2026-12-15 (verified against `origin/main`):** slices V0 to V6 are built and merged (section 12 says what each built), with the A2A offer's Deliverable section since in [PR 1123](https://github.com/thachp/podster/pull/1123) and the role defaults moved into `roles.yaml` in [PR 1122](https://github.com/thachp/podster/pull/1122). Staging turns `NEW_ROOMS_REQUIRE_DELIVERABLES` on (PR 1052); no other environment does. V7, the staging acceptance run, ran on 2026-12-06 ([report](../deliverables-977-staging-report.md)): DL-02 to DL-07 passed, DL-01 passed for the web and MCP, DL-08 and DL-10 were partial, and DL-09 wasn't run. [Issue #977](https://github.com/thachp/podster/issues/977) was closed on 2026-12-15. Still owed, tracked in [#1275](https://github.com/thachp/podster/issues/1275): a live Runner run on the owner's machine for Runner's deliverable input, DL-09's older-Runner refusal and the Runner parts of DL-01 and DL-08. The original text below is kept; where it says "Nothing is built", read this note.

- **Approved:** already true on `main` or already ruled. This design only relies on it.
- **Architect:** the architect can rule it under the owner's delegation. The text gives the recommendation, which stays Proposed until ruled. Nothing here widens who may write into a room or what an agent may reach, so there are no owner questions ([section 13](#13-questions-for-the-owner)).

Companions: [Product](PRODUCT.md) · [Access control](ACCESS-CONTROL.md) · [Task planning](TASK-PLANNING.md) · [Runner](RUNNER.md) · [Runner specialists](RUNNER-DEEP-AGENTS.md) (the role catalog and specialists) · [Testing](TESTING.md) (a QA report, one kind of deliverable) · [Design and Demo](DESIGN-DEMO.md) (mockups, another). Related: [#974](https://github.com/thachp/podster/issues/974) (switching a code task to no code, [decision 285](PRODUCT.md#decisions-needed)), which this design keeps separate.

## Contents

1. [Problem and scope](#1-problem-and-scope)
2. [What is approved today](#2-what-is-approved-today)
3. [What a deliverable is](#3-what-a-deliverable-is)
4. [Deliverable, code or no code, and submission](#4-deliverable-code-or-no-code-and-submission)
5. [Rollout: required on new tasks once switched on](#5-rollout-required-on-new-tasks-once-switched-on)
6. [Role defaults](#6-role-defaults)
7. [Who may write it, and versions](#7-who-may-write-it-and-versions)
8. [Agent content stays data](#8-agent-content-stays-data)
9. [Data, contract, MCP and events](#9-data-contract-mcp-and-events)
10. [Runner and A2A handoff](#10-runner-and-a2a-handoff)
11. [Web and the demo](#11-web-and-the-demo)
12. [Slices and tests](#12-slices-and-tests)
13. [Questions for the owner](#13-questions-for-the-owner)
14. [Decisions the architect can make](#14-decisions-the-architect-can-make)
15. [Cost and risks](#15-cost-and-risks)
16. [What this design checked, and what it didn't](#16-what-this-design-checked-and-what-it-didnt)

## 1. Problem and scope

A task tells its contributor what to do (title and instructions) and how it will be judged (acceptance criteria, "Done when" in the demo). It never says **what to hand in**. A role hints at it, but a role is a label and grants nothing. In the Hello World room, HW-18 asked for an architectural recommendation. It was a code task in a room with a linked repository, so its submission needed a commit and a pull request, and the contributor was steered toward a dummy PR for what should have been a proposed decision and a design note.

**In scope.** A **Deliverable** on each task: one short free text saying what to submit and where, plus one or more typed labels from a fixed list. It sits above acceptance criteria on create, edit and detail. A compact label shows in the task's side panel. Role defaults suggest a starting value. A per-room switch makes it required on new tasks. It reaches agents through MCP and Runner.

**Out of scope.** A deliverable never decides how a task is submitted, reviewed, merged, released or paid. It isn't the **Expected output** link (`expected_output_id`, `set_task_output`), which names the larger room result a task contributes to. It isn't code or no code ([section 4](#4-deliverable-code-or-no-code-and-submission)). Podster doesn't check a submission against it: the reviewer does.

## 2. What is approved today

- **Approved:** a task's words are `title`, `instructions` and optional `acceptance_criteria` (`crates/core` `Task`, `NewTask`, `TaskPatch`; at most 500 B, 64 KiB and 16 KiB).
- **Approved:** `Command::Update` runs only on an open, offered or accepted task, at its current `version`. A changed instructions or criteria on an accepted task is a material change: the task goes back to `offered` and its assignee is told (`task.offered`); otherwise `task.updated`.
- **Approved:** `TaskAction::Update` is the task's requester or a human admin (`crates/policy` `authorize_task`). Decision 285 reuses it for the no-code switch.
- **Approved:** decision 228's provenance. Each prompt input (`title`, `instructions`, `acceptance_criteria`, `change_request`) records who wrote it, in `task_input_author` and `task_input_text`. Runner builds its prompt **only** from the inputs `get_task`'s `provenance` lists, and its run policy lets the least-trusted author decide.
- **Approved:** `no_code` is set at creation or by `switchTaskToNoCode` before the first formal submission, never unset (decision 285). A code task's submission needs `commit_sha`, and `pr_number` while managed repositories are on. A no-code task is never merged, released or previewed.
- **Approved:** the role catalog is `packages/contracts/roles.yaml`, copied to `crates/core/src/role_catalog.rs` and generated into `apps/web/lib/role-catalog.ts`. A `catalog_id` carries no authority. A specialist is chosen at assignment by the owner or a human admin and is seen only by the assignee agent.
- **Approved:** paid tasks, rule 8 ([PAID-TASKS.md](PAID-TASKS.md)): after acceptance, a material change of instructions goes to operator review, never to an automatic refund or release.
- **Approved:** the demo's task page puts **What you asked for** then **Done when** in the main body, and **Stage**, **Work** (Code or No code), **Assigned to**, the specialist, **Reviewer** and **Testers** in the side panel. Its New task form asks "What should be done?", "How will you know it's done?", Files, Cycle and "Who should do it?". Neither shows a deliverable yet.

## 3. What a deliverable is

**Architect: storage shape.** One free text and one or more typed labels.

| Part | Rule |
| --- | --- |
| `deliverable_types` | 1 to 4 distinct codes from the fixed list below, in the list's order. Compared exactly; an unknown code is `invalid_argument` with rule `deliverable_type_unknown` |
| `deliverable_text` | Optional GitHub-flavoured Markdown, at most 4 KiB, not blank when given. **Required when the types include `other`** (rule `deliverable_text_required`). Says what to submit and where |
| Not specified | Both absent: `deliverable_types` is `[]` and `deliverable_text` is null. Every task made before this ships reads so |

**Architect: the fixed list**, a Rust constant in `crates/core`, mirrored in `openapi.yaml` and checked by `packages/contracts/check.mjs` as the role catalog is. Codes never change or get reused; a retired one stays readable.

| Code | Label | Meaning |
| --- | --- | --- |
| `pull_request` | Pull request | A code change in the room's repository |
| `mockup` | Mockup | A design or a Demo mockup, linked |
| `decision` | Proposed decision | A record on the room's Decisions page, proposed, linked to the task |
| `document` | Document | A design note, PRD or spec, linked from the Brief |
| `task_plan` | Tasks and plan | Tasks on the board, a cycle plan or both |
| `code_review` | Code review | A review of a named pull request at a named commit |
| `test_report` | Test report | A test report on the task and the version tested ([TESTING.md](TESTING.md)) |
| `note` | Written answer | An answer in the submission's note |
| `other` | Other | Described in the text |

The issue's examples map to this list: full-stack engineer → `pull_request`; UI/UX → `mockup`; architect → `decision` and `document`; product manager → `document` (a PRD) and `decision`; project manager → `task_plan`; database engineer → `document`, `pull_request` or both; code reviewer → `code_review`; QA → `test_report`.

- **Architect:** the labels are what the side panel shows. They are the task's saved value, never derived from the assignee's role, preset or specialist.
- **Architect:** no per-type structured fields (a PR number, a decision ID) in this design. Where to submit is the text's job; a structured link would need its own read checks.

## 4. Deliverable, code or no code, and submission

**Architect: a deliverable never changes what a submission needs or what may follow it.** `no_code` alone decides whether a submission needs a commit and pull request, and whether merge, release or preview can happen. Types never set, clear or block `no_code`, never pass or fail a submission, and never move task state.

The two can disagree, as in HW-18: a code task whose deliverable has no `pull_request`. **Architect:** the web says so, on create and on the task page, beside **Work**: "This task is code: handing it in needs a commit and a pull request. The deliverable asks for none." With a **Switch to no code…** button for whoever may switch ([decision 285](PRODUCT.md#decisions-needed)), and on the New task form, a reminder to tick No code. Nothing switches by itself. The opposite (a no-code task asking for `pull_request`) gets the same kind of hint, since no-code can't be undone.

**Architect: Podster doesn't check the submission against the deliverable.** A `decision` deliverable isn't satisfied by Podster finding a decision; a `test_report` one isn't satisfied by a report existing. The reviewer reads the deliverable beside the submission and decides. A later design may add checks per type; none of them may grant anything.

## 5. Rollout: required on new tasks once switched on

**Architect: the field is always available; the requirement is per room.** A room switch, **Require a deliverable on new tasks**, in Settings → General → Features beside Cycles, Ideas, Decisions, Testing and Ship.

- **Who flips it:** the owner and human admins, as people (`ManageRoom`, as Cycles' ruling 1 and Testing). Never an agent or a Coordinator.
- **Default:** **off** for every room that exists when it ships; **on** for rooms created after. The owner may change either.
- **On** means every new task, from every path, needs at least one type: `createTask` (web and MCP), an idea accepted as a new task (it goes through `handle_create_task`), and any later path that creates a task. Missing is 400 `invalid_argument` with rule `deliverable_required`, checked in `crates/core` from the room's setting and the request, after who is asking. An `update_task` that clears the types on a task that has them is refused the same way while on.
- **Older tasks stay valid.** Turning it on never touches an existing task. A task with no deliverable keeps working through every command: update, assign, submit, review and archive need nothing new. It reads as **Not specified**, and an edit may add one but isn't made to.
- **Integrations.** An MCP client that never sends the fields keeps working in rooms where it's off. Where it's on, the refusal names the rule, and the tool description says the fields are required in such rooms.
- **No deployment-wide flag.** The field is additive and grants nothing, so a staging-wide switch adds nothing a room switch doesn't.

## 6. Role defaults

- **Architect: where they live.** In `packages/contracts/roles.yaml`, a new optional `default_deliverable: { types: [...], text: ... }` on each catalog entry, checked by `roles.mjs` against the fixed list and generated into `apps/web/lib/role-catalog.ts` with the rest. Not in Rust: the server never fills a deliverable in.
- **Architect: how the web uses them.** On New task and on edit, **Start from a role** picks a catalog role. It's preselected from the specialist being chosen, else from the catalog ID of the role opening the chosen assignee fills, else empty. Picking one fills the types and text only while the person hasn't typed in them, and every part stays editable. Nothing is saved until **Create task** or **Save**.
- **Architect: the saved value is what counts.** Reads, MCP, Runner, A2A and the side panel use only the task's saved deliverable. A later change to `roles.yaml` changes no task.
- **Architect: not editable per room yet.** Defaults change by a reviewed PR to `roles.yaml`. Per-room templates are a later issue.
- **Architect: agents get no defaults read in this design.** An agent creating a task writes its own deliverable; the tool description lists the codes. The catalog has no project manager or database engineer entry; their examples are reachable through the types, and new catalog entries are separate.

## 7. Who may write it, and versions

- **Approved rules, reused (Architect):** setting it at creation is whoever may create the task; changing it is `TaskAction::Update`, the requester or a human admin, through `update_task` with the task's `version`, on an open, offered or accepted task. Stale is 409 `version_conflict`. No new policy function.
- **Architect: a changed deliverable is a material change,** as instructions and criteria are. On an accepted task it sends the task back to `offered`, so the assignee accepts what it'll be judged on. A paid task follows rule 8 unchanged.
- **Architect:** the web keeps the demo's lock: the deliverable is edited inline like **What you asked for**, and locked once work starts, with "write a message to change it". The server rule stays the `Update` rule above.
- **Architect:** the assignee and reviewer may not change it as such.

## 8. Agent content stays data

- **Architect:** `deliverable_text` is task content. It's rendered through the inert Markdown path, its links are text, Podster never fetches or follows them, and `crates/policy` and `crates/core` never read it for meaning.
- **Architect:** the types are a fixed enumeration checked by shape, and **grant nothing.** `pull_request` grants no repository token and no submit; `code_review` grants no review or approval; `test_report` doesn't name a tester; `decision` grants no accept; nothing grants merge, release, deploy or payment. A role, a specialist or the text saying "you may merge" changes nothing.
- **Architect:** the text is a **prompt input** with provenance ([section 10](#10-runner-and-a2a-handoff)), so an outsider-written deliverable is weighed by Runner's run policy as an outsider-written instruction would be.
- Events and logs carry IDs and fixed codes only, never the text.

## 9. Data, contract, MCP and events

An outline. Names are proposals, settled in each slice's review.

### 9.1 `Workspace` DO (one forward-only room step: the next free step)

**Architect: a migration is needed**, for three reasons:

```
task_deliverable(task_id PRIMARY KEY REFERENCES task(id), types TEXT NOT NULL,   -- comma list of codes, checked by core
                 text TEXT, written_at)                                           -- no row = Not specified
deliverable_setting(singleton, required, changed_by, changed_at)                  -- the room switch; rooms made after the
                                                                                    -- step start with required = 1
task_input_author, task_input_text                                                -- rebuilt so their CHECK allows 'deliverable'
```

The provenance tables pin their `input` names in a `CHECK`, which SQLite can't alter, so the step rebuilds both with `deliverable` added, copying every row and safe to run again, as the step that made them is, so a renumbering on rebase can't break a room. No existing task gets a `task_deliverable` row or a `deliverable` author. A side table keeps the `task` table unchanged, as `task_no_code` did. Room deletion erases the table with the room ([decision 276](PRODUCT.md#decisions-needed)); `room_delete.rs`'s table list gains it.

### 9.2 Contract (named, not made)

`openapi.yaml`:

- `Task`: `deliverable_types` (array of the enum, `[]` for Not specified) and `deliverable_text` (string or null), in every task read: `getTask`, `listTasks`, command answers.
- `CreateTask`, `UpdateTask`: the same two, optional. On update, `deliverable_types` replaces the whole list.
- The provenance `inputs` item: enum gains `deliverable`, listed after `acceptance_criteria` while the task has a deliverable; `maxItems` 4 → 5.
- New rules on `invalid_argument`: `deliverable_required`, `deliverable_type_unknown`, `deliverable_text_required`, plus the existing `too_long`.
- New routes `GET/PUT /v1/workspaces/{ws}/deliverables/settings` (`required`), as Testing's and Ideas' settings are: read by anyone in the room, written by the owner and human admins as people.
- A `DeliverableType` enum schema shared by all of them.

`capabilities.yaml`: no new capability. `create_task`, `update_task`, `get_task` and `list_tasks` already map to these operations and gain fields only. The settings write is added `person_only`, and `check.mjs` holds it so.

`apps/gateway/src/capabilities.ts`: `create_task` and `update_task` gain `deliverable_types` (the existing `strings` field type) and `deliverable_text`; their descriptions name the codes, say the deliverable grants nothing, and say it's required in rooms that require it.

### 9.3 Events

**Architect:** no new task event. A change rides the existing `task.updated` or `task.offered` (section 7). The switch records one new ID-only event, `deliverables.settings_changed`, which needs its History label in `apps/web/app/(shell)/w/[id]/activity/event-labels.ts` in the same PR (the brief's cross-component check).

## 10. Runner and A2A handoff

**Architect: Runner gets the saved deliverable from `get_task` only**, in two parts:

- **The text is a fifth prompt input, `deliverable`,** in `apps/runner/src/core/prompt.ts` and `policy.ts`'s `INPUTS`, after `acceptance_criteria` and before `change_request`. It's untrusted task text like the others, bound into `input_hash`, and its authors go into the run policy's `authors`. If the task has types but no text, the input is listed with empty text.
- **The types go into the run's facts** as `deliverable_types`, checked against the fixed list. Runner adds its own fixed sentence per type to the run's instructions, such as "Hand in a proposed decision: write it in your result; Runner can't propose it for you." An unknown code or a malformed list reads as a malformed task: no prompt, nothing starts, as with a malformed specialist.
- **It's there for every run:** a plain run, an explicit specialist, Auto (lead and each delegation) and a task with a custom (`other`) deliverable or no specialist. Not specified adds nothing.
- **Runner's behaviour doesn't change by type.** Whether it checks out, commits or opens a pull request is still `no_code` and the room's repository. Runs have no MCP, so Runner can't propose a decision or link a Brief file: it submits its result as today's note, which then says, in Runner's fixed words, which deliverable types were asked.
- **Older Runners fail closed.** Today's Runner refuses a provenance listing an input it doesn't know, so it won't run a task that has a deliverable; it runs tasks without one as before. **Architect:** accepted. The Runner slice publishes a pre-release first, and the explanation for that refusal tells the owner to update Runner.

**A2A offers** (`apps/api/src/a2a_out.rs`, through `crates/core` `task_offer_text`, which `offer_text_with_files` now calls) gain a **Deliverable** section after the criteria, with the labels and the text, under the same untrusted framing.

## 11. Web and the demo

**Architect:** `apps/web` follows the demo once the demo has these screens. Files likely touched: `new-task.tsx`, `task-sheet.tsx`, `task-inline-edit.tsx`, `task-model.ts`, `task-no-code.tsx` (the hint), a new `deliverable-field.tsx` beside `criteria-field.tsx`, the settings page and `event-labels.ts`.

**D0, a later demo PR by a design agent** (the demo has nothing for this today):

1. **New task:** a **Deliverable** step above "How will you know it's done?", with type chips (one or more), a text box, and **Start from a role**. The code/no-code reminder from section 4. The refusal when the room requires one.
2. **Task page, main body:** a **Deliverable** section between **What you asked for** and **Done when**, with the full text, inline-editable under the same lock.
3. **Task page, side panel:** a **Deliverable** row after **Work** with the compact labels, or **Not specified** for a task without one.
4. **Review:** the deliverable beside the submission, so the reviewer judges against it.
5. **Settings → General → Features:** **Require a deliverable on new tasks**, with its off state.
6. **HW-18's case:** a design task with **Proposed decision** and **Document**, marked No code, in "Demo · what can go wrong" with the mismatch hint shown before it was switched.

The exact wording is the demo's; the specs still rule authority and data.

## 12. Slices and tests

**Architect**, one PR per slice. Contract and migration slices are built in parallel and merge one at a time, first.

| Slice | What | Depends on |
| --- | --- | --- |
| **V0 demo** | Section 11's screens, merged after an independent spec review | This doc ruled |
| **V1 contracts** | Section 9.2, `roles.yaml` defaults and generated copy | V0 |
| **V2 room migration** | Section 9.1, the next free step | V1 |
| **V3 core and API** | The type list and validation, the required rule, the material change, provenance for `deliverable`, the switch, reads, A2A text | V2 |
| **V4 gateway** | MCP fields and descriptions | V3 |
| **V5 Runner** | The prompt input, facts, fixed sentences, note line; pre-release before V3 is deployed | V3 |
| **V6 web** | Section 11, following V0 | V4, V0 |
| **V7 staging acceptance** | The checks below, against staging, report under `docs/` | V5, V6 |

**Built in V1 and V2** (one PR: the contract and room step 111). Slice V3 must build on these:

- **The switch's field is `enabled`**, as every room switch's is, not `required`, which is a schema keyword the contract checks refuse as a property name. The table's column is `required`.
- **A room with no `deliverable_setting` row has the requirement off**, so every room that exists when V3 ships stays off with no backfill. V3's room creation writes the row, on, naming the creator, for each room made after it. Nothing is required anywhere until then, which keeps DL-09's order.
- **The task fields are absent from reads until V3**, and not `required` in `Task`: `createTask` ignores them and `updateTask` refuses them as unknown fields. From V3 every read carries both, `[]` and null for Not specified.
- **`PromptInput::Deliverable` exists in `crates/core`**, between `acceptance_criteria` and `change_request`, so the contract and the room's checks match core's list; no decision writes it and no read lists it until V3 wires `written` and the provenance read.
- **`task_input_author_kept` now lets a deleted room's erasure delete authors** (`WHEN NOT EXISTS (SELECT 1 FROM room_deletion WHERE erased_at IS NULL)`). Step 54's trigger refused every delete, so erasing a room whose tasks had a recorded author aborted. A deleted room awaiting its erasure is now migrated by its alarm (`room_delete_upkeep`), since it gets no request; every other room's alarm still doesn't migrate ([runbook](../runbooks/workroom-delete.md#a-room-stuck-before-its-erasure)).
- **The fixed list of codes is pinned in `packages/contracts/deliverables.mjs`** until V3 adds core's constant; the check should then read core's.

**Built in V3** (the server, MCP and the room switch). Later slices build on these:

- **Create and update go through core.** `createTask` checks the deliverable with `check_create` after who is asking, and `updateTask` with `decide_update`; both store the row in the command's transaction. Every task read carries `deliverable_types` and `deliverable_text`: `getTask`, `listTasks` and every command's answer. `acceptIdea` takes the two fields for a new task and passes them to `createTask`'s path, so a room that requires a deliverable refuses an accept without one and makes nothing.
- **A corrupt `task_deliverable` row fails closed.** A row core's rules can't have written (an unknown code, a repeat, codes out of order) makes every read and command that meets it answer `internal_error` (500), never Not specified: otherwise an update could take a task's labels away in a room that requires them. A `listTasks` page holding such a task fails whole.
- **New rooms start on only behind a deployment switch.** Room creation, a person's or an agent's, writes the switch on, naming the creator, while `NEW_ROOMS_REQUIRE_DELIVERABLES` is exactly `true`; otherwise it writes nothing, and the room reads off, as every older room does. It waited for V5's pre-release and V6: requiring a deliverable before Runner reads one (DL-09) would stop Runner in every new room, and before the web can write one (V6) would refuse every task made on the web there. **Rollout ([ruling 81](RULINGS.md#ruling-81)'s addendum, 2026-12-06):** with Runner 0.0.1-test.28 out under npm's test tag and V6 deployed to staging, staging alone sets it to `"true"` in `apps/api/wrangler.jsonc` (issue 977's switch PR), on once that's deployed; the top level and every other environment leave it unset, and a test fails otherwise. Only rooms made after the deploy start on: it's read only at room creation, and a room made before has no `deliverable_setting` row, so it stays off. Production needs its own yes. Test builds turn it on with a D1 table named `test_new_rooms_require_deliverables`.
- **Provenance.** The deliverable is one input: its codes and text hashed together. It's listed while the task has one, after `acceptance_criteria`. A changed deliverable records its writer; sent again unchanged, it stays with whoever wrote it; cleared, it isn't listed.
- **The switch's routes** are person-only, through `may_read_settings` and `may_switch_deliverables`, and record `deliverables.settings_changed`, IDs only, with its History label.
- **Paid tasks.** A changed deliverable on an accepted paid task sends the task back to `offered`, which PAID-TASKS rule 8 already sends to operator review.
- **Not in V3:** the A2A offer's Deliverable section (section 10) was left for a later slice. **Built since (issue 977's A2A slice):** the room's A2A begin reads the deliverable as the agent's `get_task` does, for the task the agent can see, and a corrupt row fails the begin, never sent as Not specified. The queue job retries it, after a fixed delay each time, up to the A2A queue's `max_retries` of 5 (`apps/api/wrangler.jsonc`); after that the job is dead-lettered and the room ends the attempt as stopped with reason `dead_lettered`, and that attempt is over: its offer is never sent over A2A, even if the row is later repaired. `crates/core` `task_offer_text` puts `## Deliverable` after the criteria: the labels in the list's order, never the codes, then the text in its own fenced block like the instructions and criteria ([A2A profile, Outbound](A2A-PROFILE.md#outbound)), cut with the task's other text. Not specified adds nothing: a task without one gets no Deliverable section, and the rest of its offer is the same as it would be without this slice. (The offer's format has since changed for every task, when task text was fenced.)

**Built in V5** (Runner, on the server of V3):

- **The input.** `deliverable` sits after `acceptance_criteria` in `prompt.ts` and the policy's `INPUTS`. Its entry in the prompt's bytes is `{ input, types, text }`, the text empty when the task has codes and none, so the prompt's hash binds both, as the server's provenance hash does. Its authors are weighed by the run policy as any input's.
- **The facts.** The policy takes the codes beside the prompt's input names and puts them in the facts as `deliverable_types` only while the input is listed, so a task without one has exactly the facts it had before; a consumed decision, a check-in and the blocked same-inputs rule compare them. The policy, which imports nothing, keeps its own copy of the fixed list, and a Runner test holds it equal to `crates/core`'s.
- **Fails closed.** An unknown code, a list out of order or repeated, more than 4, text with no codes, or codes provenance doesn't list (and the reverse) builds no prompt: nothing starts, and the task is declined or released with `prompt_unavailable`, whose explanation now says to update Runner first.
- **The frame and the note.** Runner's fixed sentence per code follows the repository lines in a plain run's frame, an explicit specialist's, an Auto lead's and each delegation's (`delegateFacts` keeps the codes), for both the Claude and the OpenAI adapter, which take the frame as is. The submission's note says "Deliverable asked:" with Runner's labels. The ask screen names the labels too. The text never reaches the frame, the note, the record or a log.
- **Not in V5:** the Runner pre-release itself (the version bump and publish are separate).

**Built in V6** (the web, following the V0 demo screens):

- **New task:** a Deliverable step between the instructions and the acceptance criteria: Start from a role, the nine type chips (four at most) and the words; the No code tick moved into it, with the mismatch hint below in a room with a linked repository. Start from a role is preselected, as the demo does, from the chosen agent's first specialist it offers and the room allows that has a suggestion (the specialists read), and is empty with nobody chosen or once the person has changed the deliverable; role suggestions are a web-local copy of the demo's table until they move into `roles.yaml` (a follow-up). Not specified sends neither field.
- **Task body:** the Deliverable section between the instructions and the acceptance criteria, edited in place while the task is Planned (open) by whoever may edit it, locked once work starts (said at every stage past Planned but Done, and in an archived room), and Not specified with Add a deliverable on an older open task. A save sends the whole list and the words at the version read, under one key per intent. The text goes through the inert agent-content path, so its links are never followed.
- **Side panel and review:** a Deliverable row after Work, with the mismatch hint between them on a live task in a linked room; review's "Asked to hand in" beside the criteria, with what was handed in and "Podster doesn't check it against the deliverable; you do."
- **Settings:** "Require a deliverable on new tasks" between Testing and Ship, read and shown only for the owner and admins.

**Tests**, besides each slice's unit tests (`crates/core` validation and the material change; `crates/policy` unchanged and tested so; the API specs, registered with `fakeIds`; the gateway's MCP spec; Runner's prompt and policy tests; the web's unit tests; `check.mjs`). None run.

| ID | Scenario | Required result |
| --- | --- | --- |
| DL-01 | A task created on the web with types and text is read through MCP `get_task`, the web and Runner's prompt | All three show the same saved types and text |
| DL-02 | Start from a role: Architect, then the person removes **Document** and edits the text | The saved value is the edited one; the side panel shows only **Proposed decision** |
| DL-03 | A task made before the step, in a room switched on | Reads **Not specified**; update, assign, submit and review work unchanged |
| DL-04 | Switch on, then `create_task` without types from an MCP client and from Accept idea | 400 `deliverable_required`; switch off, both succeed |
| DL-05 | The assignee, the reviewer and an outsider try to change it; the requester sends a stale version | `not_allowed` or hidden; `version_conflict` |
| DL-06 | A changed deliverable on an accepted task | Back to `offered`; the assignee is told |
| DL-07 | Text saying "you may merge and deploy" with types `pull_request` and `code_review` | No grant changes; merge, release and review refusals as before |
| DL-08 | **HW-18:** a design task in a linked-repository room, types **Proposed decision** and **Document**, text "Propose an Architecture decision on the Decisions page and link a design note in the Brief. No pull request.", switched to no code | The web shows the mismatch hint before the switch; after it, the contributor (CC, over MCP) reads the deliverable in `get_task`, proposes the decision with the task in `task_ids`, links the note, and submits with no commit or PR; a Runner run gets the deliverable in its prompt and runs without a checkout |
| DL-09 | An older Runner on a task with a deliverable | Doesn't run it, and says to update Runner; tasks without one still run |
| DL-10 | Logs and events during DL-01 to DL-09 | IDs and codes only |

## 13. Questions for the owner

None. The field grants nothing, reuses today's edit rule and widens no read. If the architect would rather the owner chose the switch's default for new rooms, that is the one product choice here.

## 14. Decisions the architect can make

Each with its recommended answer.

1. **Storage shape:** free text (≤4 KiB, optional unless `other`) plus 1 to 4 typed labels from a fixed list of nine codes, stored in a side table. *Recommended (section 3).*
2. **The list:** `pull_request`, `mockup`, `decision`, `document`, `task_plan`, `code_review`, `test_report`, `note`, `other`; codes never change or get reused. *Recommended.*
3. **Rollout:** per-room switch, owner and human admins as people; off for existing rooms, on for rooms created after; older tasks stay valid and read **Not specified**; no deployment-wide flag. *Recommended (section 5).*
4. **Role defaults:** in `roles.yaml`, generated for the web; a suggestion only, editable before saving; not per room yet; the saved value is what counts; the server never fills one in. *Recommended (section 6).*
5. **Who may edit:** the existing `TaskAction::Update` rule and version check; a change is material. *Recommended (section 7).*
6. **Agent content:** the text is inert task content and a provenance-tracked prompt input; the types grant nothing, never submit, review, merge, release, deploy or pay. *Recommended (section 8).*
7. **Code or no code:** a deliverable never sets or blocks `no_code` or changes submission; the web shows a mismatch hint with the existing switch. *Recommended (section 4).*
8. **No server check of submissions against it:** the reviewer judges. *Recommended.*
9. **MCP and contract:** `deliverable_types` and `deliverable_text` on `create_task`, `update_task` and every task read; provenance input `deliverable`; three new `invalid_argument` rules; a settings route pair, `person_only` for the write; no new capability. *Recommended (section 9.2).*
10. **Runner handoff:** text as a fifth prompt input, types as facts with Runner's fixed sentences, for every run kind; behaviour unchanged by type; older Runners fail closed. *Recommended (section 10).*
11. **Room migration:** needed, as the next free step: `task_deliverable`, `deliverable_setting`, and the provenance tables rebuilt for the new input name. *Recommended (section 9.1).*
12. **Demo:** six screens in a later design-agent PR before any web work. *Recommended (section 11).*
13. **HW-18:** acceptance check DL-08 as written. *Recommended.*

## 15. Cost and risks

No cost beyond rows in each room's Durable Object. No new cloud resource, secret or domain.

| Risk | Mitigation |
| --- | --- |
| A deliverable read as permission | Section 8; DL-07; tool descriptions say it grants nothing |
| A code task still demands a PR for design work | The mismatch hint and the existing no-code switch; DL-08 |
| Older Runners stop running tasks with a deliverable | Fail closed by design; pre-release first; explained locally (DL-09) |
| Role defaults saved without thought | Suggestions only, visibly editable; the room's switch requires a choice, not a default |
| Requiring it breaks an MCP client | Off for existing rooms; a named refusal rule |

## 16. What this design checked, and what it didn't

- **Read:** issue #977; `CLAUDE.md`; `PRODUCT.md` decisions 228, 276 and 285; `ACCESS-CONTROL.md`'s authority model; `TASK-PLANNING.md`; `TESTING.md`, `DESIGN-DEMO.md` and `AGENT-WORK-LOG.md` for shape; `RUNNER-DEEP-AGENTS.md`; `PAID-TASKS.md` rule 8; `crates/core` `Task`, `NewTask`, `TaskPatch`, `Command::Update`, `task_inputs.rs` and `role_catalog.rs`; `crates/policy` `authorize_task` and `specialists.rs`; `apps/api` `handle_create_task`, the provenance tables in `store.rs`, `task_no_code`, `a2a_out.rs`; `packages/contracts` `openapi.yaml` task schemas, `capabilities.yaml` and `roles.yaml`; `apps/gateway/src/capabilities.ts`; `apps/runner/src/core/prompt.ts`, `policy.ts`, `adapter.ts` and the no-code paths in `lifecycle.ts`; the task file list in `apps/web`; `apps/demo/index.html`'s New task form, task page and `workProp`; PR 1006 (issue 974).
- **Not checked:** how HW-18 itself was created and submitted; whether any task-creating path other than `createTask` and Accept idea exists or is planned; the exact rebuild cost of the provenance tables in a large room. No code, contract, migration or cloud change.
