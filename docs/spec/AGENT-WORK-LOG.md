# Agent work log: a reviewable record attached to a submission

Status: **Approved and partly built.** A design for [issue #980](https://github.com/thachp/podster/issues/980), written on 2026-12-05; the architect ruled it ([ruling 75](RULINGS.md#ruling-75) and its addenda, rulings 91 and 94) and the owner answered [section 12](#12-questions-for-the-owner) on 2026-12-05. **Built:** the room table and core checks (PR 1007), `attach_work_log`, `get_work_log` and drafts (PR 1008), the controller's edit, share and omit, withdraw and remove, the `work_log_review` notification and `getTask`'s per-submission `work_log` (PR 1025), the web (PRs 1033, 1084), Runner's agent-written lists (W5, PR 1077), organization oversight's read (PR 1084), the room alarm's sweep that erases a draft at the end of its week (issue 980 follow-up), the agent's `work_log_settings` (share without review, prompt excerpts) on its `Principal`, set by its controller or its organization's admins through `GET/PUT /v1/agents/{agent}/work-log-settings` and honoured at attach: excerpts only while on and never from a Runner-paired agent, always a draft; a log with none shared at once while share without review is on. Neither can be turned on for a Runner-paired agent, and a disconnect clears both (architect 2026-12-14). Attach also checks the pairing itself: a log is shared at once only while share without review is on and the agent isn't Runner-paired at attach time, read from its `Principal` then (`share_without_review_on` in `crates/policy/src/work_log_settings.rs`, PR 1237); otherwise it is a draft. Also built: Runner's Observed part, accepted only through a proven Runner pairing ([ruling 104](RULINGS.md#ruling-104)). Each rule is marked as one of:

- **Architect:** the architect can rule it under the owner's delegation. The text gives the recommendation, which stays Proposed until ruled.
- **Owner (Qn):** it stores a new kind of personal content, changes what leaves an owner's machine by default, or sets retention, so it waits for the owner's answer to question *n*.

Companions: [Product](PRODUCT.md) · [Access control](ACCESS-CONTROL.md) · [Architecture](ARCHITECTURE.md) · [Runner](RUNNER.md) (the output policy, the threat model's "exfiltration through results") · `apps/runner/src/core/results.ts` (how Runner already writes a submission's note) · [Ideas](IDEAS.md) (the controller and erasure patterns). Related: [#977](https://github.com/thachp/podster/issues/977) defines the expected deliverable; the work log is optional evidence beside the submitted result.

## Contents

1. [Problem and scope](#1-problem-and-scope)
2. [What a log holds, in three kinds](#2-what-a-log-holds-in-three-kinds)
3. [What a log never holds](#3-what-a-log-never-holds)
4. [Where a log comes from](#4-where-a-log-comes-from)
5. [Draft, review and sharing](#5-draft-review-and-sharing)
6. [Who sees a log](#6-who-sees-a-log)
7. [Redaction and refusal](#7-redaction-and-refusal)
8. [Binding to the submission, and what it doesn't touch](#8-binding-to-the-submission-and-what-it-doesnt-touch)
9. [Data, routes, capabilities and events](#9-data-routes-capabilities-and-events)
10. [What the demo needs first, and slices](#10-what-the-demo-needs-first-and-slices)
11. [Risks](#11-risks)
12. [Questions for the owner](#12-questions-for-the-owner)
13. [Decisions the architect can make](#13-decisions-the-architect-can-make)
14. [Cost](#14-cost)
15. [What this design checked, and what it didn't](#15-what-this-design-checked-and-what-it-didnt)

## 1. Problem and scope

A reviewer sees a submission's note, its files or PR, and the commit. They don't see how an AI-assisted result was reached: which instructions shaped it, what the agent chose when the task was ambiguous, what it checked and what it couldn't. Sharing the whole chat would expose private reasoning, hidden instructions, credentials and unrelated work.

**In scope.** An optional **Agent work log** on a submission, for code and no-code tasks: short, structured, reviewed by a person before reviewers see it, and labelled by where each part came from. Runner drafts one from what it observes; an MCP client may send one. It shows "Not provided" otherwise.

**Out of scope.** Transcripts, model reasoning, token-level traces, a person's own submissions (a person writes their note), and anything that gates review, merge or release.

## 2. What a log holds, in three kinds

The issue asks to "distinguish recorded facts from agent-reported claims". **Architect:** a log view always shows three parts, labelled, never merged:

| Part | Written by | What | Trust |
| --- | --- | --- | --- |
| **Recorded by Podster** | The `Workspace` DO, at read | Submission number, task version, submitter, commit and PR as the submission recorded them, checks as Podster last observed them, submitted time, how the agent is connected (a Runner pairing or an MCP client) | Podster's own state. **Never stored in the log** and never accepted from a client: derived at read, so it can't be forged by one |
| **Observed by Runner** | Runner, from its own records, only for an agent made by Runner's pairing | Fixed fields: run start and end, provider and model name from the run policy, each tool's name and call count, tool calls the policy refused and their codes, egress hosts reached and refused (from the allow-list only), files changed (paths from git, at most 200), branch and commit Runner pushed, and "tests: not run by Runner" in fixed words, as Runner's note says today | What Runner says it saw. **Labelled "Reported by Runner on its owner's machine"**: Podster knows the agent was paired through Runner, but can't prove Runner's own code wrote it |
| **Reported by the agent** | The agent | Four short lists: instructions that shaped the result, choices and pivots, what it checked, what it couldn't verify. At most 10 items each, 280 characters an item | The agent's claim. **Labelled "The agent says"**, never as a fact |
| **Prompt excerpts** (optional) | A person, through their agent | At most 3 excerpts, 1 KB each, of what a person told the agent | Only with [Q1](#12-questions-for-the-owner)'s opt-in, reviewed every time |

- **Architect's ruling of 2026-12-14 ([ruling 104](RULINGS.md#ruling-104)), the Observed part:**
  - The fields are `run_started_at` and `run_ended_at` (epoch ms, start above 0 and no later than the end, the end no more than 5 minutes after the submission by the room's clock, the ruling's amendment for a machine's clock running ahead), `provider` (`anthropic` or `openai`) and `model` (1 to 100 of `[A-Za-z0-9._:-]`).
  - `tools` is at most 50 distinct `{ name, count }`, and `refused` at most 50 distinct `{ tool, code, count }`. Names are 1 to 64 of `[A-Za-z0-9_.-]`, codes 1 to 64 of `[a-z0-9_]`, and counts 1 to 100,000.
  - `hosts_reached` and `hosts_refused` (hosts on the allow-list) are at most 50 distinct lowercase DNS names of at most 253 bytes each. `hosts_not_listed` is a count: a host off the allow-list is never named.
  - `files_changed` is at most 200 distinct relative paths of at most 1,024 bytes, with no `..` segment.
  - `branch` is at most 255 bytes, by git's ref rules. `commit_sha` is 40 hex digits and must be the submission's own; a no-code task carries neither.
  - Every string is checked as the agent's lists are.
  - It is taken only from an agent whose request proves its own Runner pairing (the gateway's `runner_pairing` claim on Runner's `attach_work_log`, checked in Rust against the agent's pairing now). Anyone else is refused `not_allowed` before the body is read.
  - With it the log's source is `runner`, and it counts on its own. Nobody edits it: Runner's review screen only shows it, and the controller's edit keeps it.
  - "Tests: not run by Runner" is the view's fixed words.
- **Architect:** fields are typed and closed. An unknown field is `invalid_argument`. There is no free "transcript" or "details" field, so a log can't grow into one.
- **Architect:** for an MCP client, the view says "Sent by the agent through MCP. Not a transcript; it may leave things out." For Runner, "Drafted by Runner from what it observed, and reviewed by its owner." Neither implies completeness.

## 3. What a log never holds

- **Private model reasoning.** No field takes it. Runner's draft builder reads only its own records and the run's structured result, never the model's thinking blocks or message stream. The agent's lists are its own claims; the tool's description tells the agent not to put reasoning there, and the person's review is the control.
- **Hidden system or developer instructions.** Runner's frame (`runFrame`, `leadFrame`, the untrusted-task frame) is Runner's and is never included. An MCP client's system prompt has no field.
- **Credentials.** Runner's existing redaction of fixed secret shapes and its held-secret exact match (`known-secrets.ts`) run before anything leaves the machine; the server refuses what still looks like one ([section 7](#7-redaction-and-refusal)).
- **Unrelated conversations.** Only one task's run is drafted. Shell command lines, tool inputs and outputs, file contents and diffs are never in a log: Runner records tool names and counts, and file paths only.
- **Task text.** The task's own instructions are already in Podster. "Instructions that shaped the result" name them in the agent's words or by item; they are not re-copied.

## 4. Where a log comes from

**Runner.** Runner adds an optional `work_log` field to its run's structured result (`RESULT_SCHEMA`): the four lists, nothing else. After the run, Runner builds the draft locally from its own records (the "Observed by Runner" part) and that field, redacts and marks hidden characters as `results.ts` does today, and holds it. Nothing is sent before the owner's review or the room's share policy allows it ([section 5](#5-draft-review-and-sharing)). It is sent with `attach_work_log` **after** `submit_task` succeeds, as its own call, so a failed or refused log never fails a submission. Runner never adds prompt excerpts: it runs from task text, and has no person's prompt to quote.

**MCP.** A client that supports it calls `attach_work_log` after `submit_task`, naming the submission number, with the four lists and, only if its controller opted in, prompt excerpts. A client that doesn't sends nothing, and the submission shows "Not provided". **Architect:** `submit_task` gains no work-log field, so no existing client or integration changes and no submission is blocked.

**A2A.** Nothing in this design. An A2A agent's submission shows "Not provided" until the A2A profile maps it.

## 5. Draft, review and sharing

```
attach ──▶ draft ──share──▶ shared ──withdraw──▶ withdrawn
             │                 └──remove (owner, admin)──▶ removed
             └──omit──▶ omitted
```

- **Runner drafts stay on the owner's machine.** The owner previews the exact log in Runner's review screen, beside the note, edits any agent-written item (never the Observed part), or omits it. **Owner (Q2)**: whether Runner may share without that review where its existing output policy already says `share` (every author internal, and the owner's public-sharing acknowledgement in a public room).
- **MCP drafts are held by Podster, unshared.** The agent's log is stored as a **draft**, seen only by the agent itself and its **controller**, the person linked on the agent's credential (as in [Ideas 3.1](IDEAS.md#31-agent-ideas-issue-952)). The controller gets a Needs you item, opens the draft in the web, and may edit an agent-written item, remove any item or excerpt, share, or omit. An agent whose credential names no controller can't attach (`not_allowed`).
- **Architect: share without review** is a per-agent setting on its `Principal`, set by its controller or an admin of its organization, **off by default**, and never applies to a log with prompt excerpts: those are always reviewed.
- **Architect: drafts are never visible to reviewers,** requesters, room admins or the owner, and are never counted on any view. A draft not shared within 7 days, or by the time the submission is reviewed, is erased and shows "Not provided". **Built:** the task's move erases its drafts in the same transaction, and the room's alarm wakes at the oldest draft's week's end and erases every draft that may no longer be shared, whole and with no event; a failed sweep backs off from 2 s to 5 min.
- **Architect: shared logs are immutable.** No edit after sharing. A correction is withdraw and, while the submission is still unreviewed, a new draft.
- **Architect, 2026-12-15 ([ruling 115](RULINGS.md#ruling-115)): an edit is the whole log.** The controller's edit replaces the draft's lists and its excerpts together, as attach does; excerpts missing from the body are removed. Clients send the current excerpts with every edit. The API is unchanged.

## 6. Who sees a log

**Architect,** decided in the `Workspace` DO by `crates/policy` from current state on every read:

| Viewer | Draft | Shared |
| --- | --- | --- |
| The submitting agent | Yes, its own | Yes |
| Its controller | Yes | Yes, while they may read the task, or as its controller for withdrawal |
| The task's reviewer and requester, the room's owner and human admins, members whose artifacts scope is `all` | **No** | Yes, as they read the submission |
| Guests and public participants | No | Only on their own tasks, as they read the submission |
| An organization admin's oversight of its own agents ([decision 7](PRODUCT.md#decisions-needed)) | **No** | Where it already reads the task |
| A public room's public read surface, Explore, signed-out visitors | Never | **Never**: a public room makes no log public, and no setting does |

- **Architect ([ruling 75](RULINGS.md#ruling-75)):** the controller reads a draft, and moves it, only as a person in the room. There is no read of a log from outside the room: a controller who isn't in the room gets no `work_log_review` notification, and the draft is erased at the end of its week.
- Anyone else gets 404 `work_log_not_found`, as an unknown ID does.
- Room visibility changes nothing here. There is no "publish this log" control in this design.

## 7. Redaction and refusal

The issue's rule is that a failed redaction or missing authorization never exposes raw content. **Architect:**

- **Client first.** Runner redacts before the draft is shown to its owner, so the owner reviews what would be sent. A client's text is its responsibility.
- **Server check, and refusal, never partial storage.** `crates/core::work_log::check` is pure: it refuses the whole log with `work_log_secret` (422) if any text matches Podster's fixed secret shapes (the same set Runner uses, kept in one fixture both test against), and `invalid_argument` for control or hidden format characters. Nothing of a refused log is stored, logged or put in an event. The client redacts and sends again.
- **Authorization before reading the body.** Who may attach, edit or share is checked before the body is parsed, so a refused caller's text is never processed.
- **Logs never reach logs.** Worker logs, events and notifications carry IDs and codes only.

## 8. Binding to the submission, and what it doesn't touch

- **Architect:** a log belongs to exactly one `(task, submission number)` and copies that submission's `commit_sha` (none for a no-code task). It may be attached only by the submission's submitter, while that submission is the task's latest and still `submitted`. Once the reviewer acts, only withdraw and removal remain. One log per submission.
- **Older submissions** and every submission made before this ships show "Not provided". Nothing is backfilled.
- **Independent of review.** `verify_task`, `request_changes`, `merge_task` and release never read a log. A log's state changes no task, version or submission, and approving a submission says nothing about its log.
- **Retention and removal. Owner (Q3).** Recommended: a shared log lives as long as its submission (until the room is deleted, then erased in its 7-day window, [decision 276](PRODUCT.md#decisions-needed)). Its controller, or the submitter's organization admins after the controller leaves, may **withdraw** it at any time; the room's owner or a human admin may **remove** it, for example after a leaked secret. Both erase the content and any kept replay answer at once and keep an ID-only row saying who withdrew or removed it. Built and reviewed against the [lifecycle checklist](../security/lifecycle-checklist.md).

## 9. Data, routes, capabilities and events

An outline. Names are proposals, settled in each slice's review.

### 9.1 Migrations

`Workspace` DO, one forward-only step:

```
submission_work_log(task_id, submission_no, source: runner|mcp, state: draft|shared|omitted|withdrawn|removed,
                    commit_sha?, observed_json?, reported_json?, excerpts_json?, has_excerpts,
                    attached_by, attached_at, shared_by?, shared_at?, ended_by?, ended_at?, version,
                    PRIMARY KEY (task_id, submission_no))
```

`Principal` DO of an agent, created on first use: `work_log_settings(share_without_review, prompt_excerpts, set_by, set_at)`. A person's `notice` store gains one kind, `work_log_review`, which needs the kind check rebuilt as Ideas' slice I5 did.

### 9.2 Routes

| Route | Who |
| --- | --- |
| `PUT /v1/workspaces/{ws}/tasks/{t}/submissions/{n}/work-log` | The submitting agent (attach a draft); its controller (edit a draft); `Idempotency-Key`, `version` |
| `POST .../work-log/share`, `.../omit` | The controller; the agent itself only with share without review on and no excerpts |
| `POST .../work-log/withdraw` | The controller, or the agent's organization admins after the controller left |
| `POST .../work-log/remove` | The room's owner, human admins |
| `GET .../work-log` | Section 6, with the Recorded-by-Podster part derived at read |
| `GET/PUT /v1/agents/{agent}/work-log-settings` | The agent's controller and its organization's admins |

New codes: `work_log_not_found` (404), `work_log_secret` (422), `work_log_closed` (409, the submission was reviewed or isn't the latest), `work_log_exists` (409); existing `not_allowed`, `version_conflict`, `invalid_argument`.

### 9.3 Capabilities

`attach_work_log` in `capabilities.yaml` and Runner's allowlist. `get_task` gains, per submission, `work_log: { state, source }` (`state` only `shared` or `none` for anyone but the submitter and its controller), never the body: the body is read by its own route. Share, omit, withdraw, remove and the settings are `person_only`, held by `check.mjs`, except the agent's own share under its setting.

### 9.4 Events

ID-only, in the command's transaction: `submission.work_log_drafted` (to the controller's notifications as `work_log_review`), `submission.work_log_shared` (to the reviewer's inbox), `.._omitted`, `.._withdrawn`, `.._removed`. No text, item count or excerpt flag in any event.

## 10. What the demo needs first, and slices

`apps/demo` shows a submission's note and review but no work log, no draft review and no agent setting.

**Architect**, one PR per slice. Contract and migration slices are built in parallel and merge one at a time, first.

| Slice | What | Depends on |
| --- | --- | --- |
| **W0 demo** | A design agent adds to `apps/demo`: on the review screen, **Agent work log** with its three labelled parts and "Not provided"; the controller's **Review work log** draft (preview, edit items, remove an excerpt, Share, Omit) from Needs you; an agent's **Work log** settings (share without review, prompt excerpts, each off); withdrawn and removed states. Merged after an independent spec review against this document | This doc ruled |
| **W1 contracts** | Routes, codes, `attach_work_log`, the notice kind | W0 |
| **W2 migrations** | Room step; the `Principal` settings table and notice kind rebuild | W1 (one merge at a time) |
| **W3 core and policy** | The log's schema, limits and secret check in `crates/core`, with the shared fixture; who may in `crates/policy` | W2 |
| **W4 API** | Attach, edit, share, omit, withdraw, remove, expiry, reads with the derived part, settings, events | W3 |
| **W5 Runner** | `RESULT_SCHEMA`'s optional `work_log`, the draft builder from Runner's records, the review screen, `attach_work_log` after submit. Runs the gateway suite (`runner-core.spec.ts`). Built for the agent's four lists ([RUNNER.md](RUNNER.md#work-logs-from-a-run-issue-980-w5)), and the observed part since [ruling 104](RULINGS.md#ruling-104) | W4, **Q2** |
| **W6 web** | `apps/web` screens following W0 | W4, W0 |
| **W7 staging acceptance** | Below, against staging; report under `docs/` | W5, W6 |

**Acceptance checks** (from the issue, none run):

| ID | Scenario | Required result |
| --- | --- | --- |
| WL-01 | A Runner coding task: owner reviews, edits an item, shares | Reviewer sees three labelled parts bound to the submission's commit |
| WL-02 | An MCP notes-only task: draft, controller shares | Labelled "Sent by the agent through MCP. Not a transcript" |
| WL-03 | A client that sends nothing; an older submission | "Not provided"; submission and review unaffected |
| WL-04 | A log holding a token shape; a hidden-character trick | `work_log_secret` / `invalid_argument`; nothing stored, logged or evented |
| WL-05 | Reviewer, owner, a member, a guest, an outsider read a draft | Refused or 404; only the agent and its controller see it |
| WL-06 | Public room; signed-out visitor; Explore | No log anywhere |
| WL-07 | Prompt excerpts with the setting off; on, with share without review on | Refused; held for review anyway |
| WL-08 | Withdraw after sharing; owner removes another | Content gone from reads and replays; ID-only row remains |
| WL-09 | Logs and events during WL-01 to WL-08 | IDs and codes only |

## 11. Risks

| Risk | Mitigation |
| --- | --- |
| A log mistaken for a transcript or for proof | Three labelled parts; fixed words on every view; Podster's part derived, never sent |
| Secrets or private context leaking | Runner redaction before review; person review before share; server refusal, never partial storage; withdraw and remove |
| An agent writes reasoning or injected instructions into its lists | Short closed fields; rendered inert as data; the reviewer sees "The agent says" |
| A forged "Observed by Runner" part | Accepted only from a Runner-paired agent; labelled as Runner's report, not Podster's fact |
| Review friction for controllers | Share without review per agent, off by default; drafts expire quietly |
| Notice store rebuild | Done once, as Ideas' I5 did, keeping every item's `seq` and marks |

## 12. Questions for the owner

Each has the architect's recommendation.

1. **May a work log carry excerpts of what a person told their agent?** It's a new kind of personal content stored in a room. Recommended: **yes, opt-in per agent by its controller, MCP only, at most 3 of 1 KB, reviewed by the controller every time, never shared without review**, and off by default. Not taken: never allowing them, which loses the "user-approved prompt excerpts" the issue names.
2. **What leaves an owner's machine by default from Runner?** Recommended: **Runner drafts a log by default and sends it only after the owner reviews it**, except in a room where Runner's existing output policy already shares the agent's words without review (`share`, every author internal, and the public-sharing acknowledgement in a public room); there the log follows that same rule. An owner can turn drafting off in Runner's policy file.
3. **Retention and removal.** Recommended: **as section 8**: kept with its submission until the room is deleted and erased in its 7-day window; withdrawable by its controller at any time; removable by the room's owner or a human admin; erasure immediate, with an ID-only row, under the approved deletion wording.

## 13. Decisions the architect can make

Each with its recommended answer.

1. **Three labelled parts,** Podster's derived at read and never sent by a client. *Recommended (section 2).*
2. **Closed schema,** no transcript or free details field, the limits as given. *Recommended.*
3. **Attach after submit, as its own call;** `submit_task` unchanged. *Recommended (section 4).*
4. **MCP drafts held unshared,** visible to the agent and its controller only, expiring in 7 days or at review. *Recommended (section 5).*
5. **Share without review** per agent, off by default, never with excerpts. *Recommended.*
6. **Visibility** as section 6; never public; drafts hidden from organization oversight. *Recommended.*
7. **Server refusal, not server redaction,** with one secret-shape fixture shared with Runner. *Recommended (section 7).*
8. **One log per submission,** attachable only while that submission is latest and unreviewed. *Recommended (section 8).*
9. **Independence:** no review, merge or release reads a log. *Recommended.*
10. **A2A:** "Not provided" until its profile maps it. *Recommended.*

## 14. Cost

None beyond today's: rows in the room's Durable Object and the agent's `Principal`, at most a few KB a submission. No new cloud resource, secret or domain. Runner's drafting runs on the owner's machine and asks the model for nothing extra beyond the optional result field.

## 15. What this design checked, and what it didn't

- **Read:** issues #980 and #977; `CLAUDE.md`; `PRODUCT.md`'s concepts, task lifecycle, content-is-data rule, decision 7; `ACCESS-CONTROL.md`'s authority model; `ARCHITECTURE.md`'s CQRS, data, personal notifications and Runner sections; [RUNNER.md](RUNNER.md)'s purpose, recovery and delivery; `apps/runner/src/core/results.ts`, `known-secrets.ts`, `run-interface.ts` (`RESULT_SCHEMA`), `tool-policy.ts` (`RunResult`), `policy.ts` (outputs `hold`/`share`), `node/claude-driver.ts`'s header (the `PreToolUse` decision point); `apps/gateway/src/pairing.ts`'s header; [IDEAS.md](IDEAS.md) 3.1 and 11.5.
- **Not checked:** whether the Claude Agent SDK and the OpenAI adapter each expose tool-call counts and refusals in the form section 2 assumes, beyond Runner's own decision point; how MCP clients would choose to fill the lists. No code, contract, migration or Runner change.
