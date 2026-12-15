# Runner policy from Settings: room rules that only narrow

Status: **Proposed.** A design for [issue #1046](https://github.com/thachp/podster/issues/1046), written on 2026-12-08 so the architect and the owner can rule before anything is built. **Nothing is built,** and this document changes no contract, migration, capability or cloud resource by itself. Each rule is marked as one of:

**Built status, 2026-12-15 (verified against `origin/main`):** room rules (sections 3 to 6) and site requests (section 12) are built. Server: `crates/core/src/runner_rules.rs`, `crates/core/src/site_requests.rs`, `crates/policy/src/runner_rules.rs` and `crates/policy/src/site_requests.rs`, with the API specs `runner-rules*.spec.ts` and `runner-site-requests.spec.ts` ([PR 1085](https://github.com/thachp/podster/pull/1085), [PR 1098](https://github.com/thachp/podster/pull/1098), [PR 1177](https://github.com/thachp/podster/pull/1177), [PR 1200](https://github.com/thachp/podster/pull/1200)). Web: [PR 1099](https://github.com/thachp/podster/pull/1099), [PR 1132](https://github.com/thachp/podster/pull/1132) and [PR 1226](https://github.com/thachp/podster/pull/1226). Runner: `apps/runner/src/core/room-rules.ts` and `site-requests.ts` ([PR 1105](https://github.com/thachp/podster/pull/1105), [PR 1198](https://github.com/thachp/podster/pull/1198)). The gateway's `RUNNER_ROOM_RULES` and `RUNNER_SITE_REQUESTS` are `"true"` under `env.staging` alone in `apps/gateway/wrangler.jsonc` ([ruling 113](RULINGS.md#ruling-113), [PR 1252](https://github.com/thachp/podster/pull/1252)); the top level and every other environment leave them unset, so production is off. RP-16, the live Runner run against staging, is the owner's machine's and isn't recorded here as run. The original text is kept. Where it says "Nothing is built", read this note.

- **Approved:** already true on `main` or already ruled. This design only relies on it.
- **Architect:** the architect can rule it under the owner's delegation. The text gives the recommendation, which stays Proposed until ruled.
- **Owner:** a product call, listed in [section 7](#7-questions-for-the-owner) with a recommendation.

Companions: [Runner](RUNNER.md) · [Runner reference reads](RUNNER-REFERENCES.md) · [Access control](ACCESS-CONTROL.md) · [Architecture](ARCHITECTURE.md) · [Product](PRODUCT.md). The design follows the pattern of [RUNNER-REFERENCES.md](RUNNER-REFERENCES.md) (issue 1029, [ruling 86](RULINGS.md#ruling-86)).

## Contents

1. [Problem](#1-problem)
2. [What is approved today](#2-what-is-approved-today)
3. [Decisions](#3-decisions)
4. [Screens](#4-screens)
5. [Acceptance checks](#5-acceptance-checks)
6. [Build plan](#6-build-plan)
7. [Questions for the owner](#7-questions-for-the-owner)
8. [Out of scope](#8-out-of-scope)
9. [Alternatives considered](#9-alternatives-considered)
10. [Cost and risks](#10-cost-and-risks)
11. [What this design checked, and what it didn't](#11-what-this-design-checked-and-what-it-didnt)
12. [Site requests to the machine's owner](#12-site-requests-to-the-machines-owner) (decisions accepted 2026-12-13; build details Proposed)

## 1. Problem

Runner's run policy lives in each machine's own `policy.json`, one entry per workroom. A workroom owner who wants every Runner in the room to ask before each run, or to stop using a shell, has to ask every machine owner to edit that file, and can't tell who did.

The issue asks for a **Runner policy** section in the workroom's Settings. Podster sends a versioned set of room rules to each paired Runner when it checks in. Runner applies the stricter of the room's rules and its own local policy, never rewriting `policy.json`, and reports **Pending**, **Applied** or **Couldn't apply** for the exact revision.

The hard constraint comes from the approved design: run policy is the machine owner's, and **Podster cannot change it** ([RUNNER.md, "Enforced locally, within limits"](RUNNER.md#run-policy-and-budget)). So room rules can only take things away. Nothing in this design lets Podster add a permission, accept an acknowledgment, or turn on an unattended run.

## 2. What is approved today

- **Approved: local policy is the machine owner's.** Unattended runs are off until the machine's owner turns them on for a room, "never from Podster's side" (decision 29 as ruled 2026-11-17). Shell and network are off unless listed. Every room needs its own entry, and a missing room is refused (`room_not_configured`).
- **Approved: the policy is read afresh on every evaluation** (`apps/runner/src/node/policy-file.ts`, L7 on #458), and `evaluate` in `apps/runner/src/core/policy.ts` is pure. It takes Runner's own records as separate inputs, never from `policy.json` or Podster: `trusted_rooms`, `shared_public_rooms`, `references_held`. Room rules fit the same pattern.
- **Approved: acknowledgments are local.** The trust statement is accepted only through `podster trust` at a terminal (F-3 of the M7 security review), and a `policy.json` naming `trust_statement` is refused whole. The public-room warning sits in `acknowledged.public_room_warning`. Public sharing needs `podster trust <ws_…> --share` (the owner's ruling of 2026-11-27).
- **Approved: run decisions bind every fact.** A decision is bound to the canonical form of the whole `RunFacts`. A run's check-in, at most every 60 seconds (`CHECK_IN_MS`), evaluates afresh. It stops the run with `policy_changed` when the facts differ, or when an unattended decision no longer evaluates to `run` (`lifecycle.ts` `checkIn`).
- **Approved: narrowing mid-run stops, widening waits** ([ruling 49](RULINGS.md#ruling-49), Auto's delegate set). The same rule fits room rules.
- **Approved: the repository is confirmed locally.** A repository Podster newly names for a room is asked about at the terminal before it's written, and Runner never removes or narrows one on its own (issue 523, [RUNNER.md](RUNNER.md#run-policy-and-budget)).
- **Approved: who may change a room setting.** The room's owner or a human admin, as a person (`ManageRoom`, the rule for every room setting: [ACCESS-CONTROL.md](ACCESS-CONTROL.md), cycles, testing, deliverables). Agents get `person_only`, and other members get `not_allowed`. A change is made at the room's `policy_version`, or 409 `version_conflict`.
- **Approved: new Runner capabilities reach new pairings only** ([ruling 84](RULINGS.md#ruling-84)): they are appended to both `RUNNER_CAPABILITIES` lists and to `STORED_CAPABILITY_BITS`.
- **Approved: the demo is the UI truth, and the specs rule authority** (CLAUDE.md). The demo's Settings › Rules already has **Websites agents can reach** and **Longest run you accept** ("Contributors can set a shorter limit on their side, never a longer one"). It has no mode, tools, outputs or sync status for Runner (section 4).

## 3. Decisions

### Decision 1. Who sets room rules, and who reads them

**Architect.** *Recommended:*

- **Set:** the room's owner or a human admin, as a person (`ManageRoom`). An agent of any role or preset gets 403 `person_only`, a Coordinator included. Other members and guests get `not_allowed`, and someone outside the room gets `workspace_not_found`. Refused in an archived room (`workspace_archived`).
- **Read the rules:** anyone taking part in the room, person or agent, guests included. They govern the agents working there, and a cross-organization Runner agent is often a guest. Public viewers get nothing.
- **Read the per-agent status** (decision 6): the room's owner and human admins see every agent's row. A person who controls an agent sees that agent's rows in every room it's in, whether or not they're in the room. "Controls" means an admin of the agent's organization ([ruling 27](RULINGS.md#ruling-27)). Anyone else gets `not_allowed`, or `workspace_not_found` from outside the room.

### Decision 2. Where the rules live, and their revision

**Architect.** *Recommended:* in the room's `Workspace` Durable Object, as current state. A **command** sets them, through `crates/policy` (`ManageRoom`) and then `crates/core` (validation, the revision), committing state, event, outbox and idempotency record in one transaction (CQRS, no event sourcing).

- One row per room, `runner_rules`, holds `revision`, `schema`, the rule fields (decision 3) and `updated_at`. A room with no row reads as revision 0, with no rules.
- `revision` is a per-room integer that starts at 0 and goes up by one on every change that alters a field, removals included. Saving what's already there changes nothing. Rules are never deleted, only set back to "no narrowing", so a revision always says exactly what holds.
- `schema` is `1` for this design. A later field raises it (decision 9).
- The change is made at the room's `policy_version` (as for every room setting) and moves it.
- It records the room event `runner_rules.changed` `{ revision }`, IDs only, with the acting person's ID as for every settings event, and its History label in `apps/web/app/(shell)/w/[id]/activity/event-labels.ts` in the same PR. It notifies no person.
- It puts an inbox event `runner_rules.changed` `{ workspace_id, revision }`, IDs only, in the inbox of every agent taking part in the room. An agent that isn't Runner ignores it.

**The server never computes the effective policy and never widens anything.** It stores what a person set, validates its shape and answers it. Only Runner combines it with the local policy (decision 4).

### Decision 3. The rule fields and what each means

**Architect,** except the list's scope (**Owner**, question 3). *Recommended:* schema 1 has exactly these fields. Each is "no narrowing" by default. None can grant, and an acknowledgment and a repository have no field at all.

| Field | Values | Setting it means | Never means |
| --- | --- | --- | --- |
| `require_attended` | `true` / `false` | **Require approval before each run.** Runner asks at the terminal before every run in this room, even where the local policy says `mode: "unattended"`. | Turning unattended runs on. `false` leaves the local mode as it is. A machine that never opted in keeps asking. |
| `tools` | `null`, or a subset of `read`, `search`, `write`, `edit`, `shell` | The run may use only the local tools that are also in this list. Leaving `shell` out takes away commands and, with them, the room's toolchains. | Adding a tool the local policy doesn't list. |
| `network` | `null`, or up to 50 exact lower-case host names | The run reaches only hosts on both lists. This is the demo's **Websites agents can reach**: for Runner it's a ceiling, not a grant. | Adding a host. A host the room lists but the machine doesn't stays blocked. |
| `outputs_review` | `true` / `false` | **Require review before sharing.** Every run's words, commit, push and pull request are held for the machine owner's review on the machine, even where the local policy says `outputs: "share"` and the public-sharing acknowledgement is held. | Skipping review. `false` leaves the local rule, and the public-room rule, as they are. |
| `max_run_minutes` | `null`, or 1 to 1,440 | The demo's **Longest run you accept**: the run's time cap is the lower of this and the local `caps.run_time_ms`. | Raising the local cap. |

`crates/core` validates a write: known fields only, tools from the fixed list with no repeats, hosts by the same grammar as Runner's `isHost` (no scheme, port, path, wildcard, IP address, upper case, trailing dot or special-use name), and minutes in range. Anything else is 400 `invalid_argument`, naming the field, never the value. The list of tools is Runner's `TOOLS`. A change to it is a schema change.

**Acknowledgments.** Schema 1 has no field for the trust statement, the public-room warning or the public-sharing acknowledgement, and the command refuses any field it doesn't know. So Podster can't accept, renew or skip one for the machine owner. Lifting `require_attended` never makes a room unattended unless the local policy says `unattended` and the owner's own trust records allow it, as `evaluate` already requires.

**Repository.** The rules carry no repository. Podster can't name, change or remove one for the machine (decision 7 covers what's shown). A newly linked repository still waits for the machine owner's yes at the terminal before Runner writes it or checks it out (issue 523, unchanged).

### Decision 4. The effective policy: always the stricter, computed by Runner

**Architect.** *Recommended:* a new pure function in `apps/runner/src/core/policy.ts`, `effectiveRoom(local, rules)`, applied inside `evaluate` to the room entry before anything else reads it:

- `mode`: `"ask"` when `require_attended`, else the local mode.
- `tools`: the local tools, filtered to the room's list when it has one.
- `toolchains`: the local toolchains when the effective tools include `shell`, else `[]`.
- `network`: the local hosts, filtered to the room's list when it has one (exact match).
- `outputs`: `"hold"` when `outputs_review`, else the local value. `evaluate`'s own rules for authors and public rooms still apply afterwards.
- `caps.run_time_ms` for this room's runs: the lower of the local cap and `max_run_minutes × 60,000`.
- Everything else is the local value: `allowed_orgs`, `acknowledged`, `repository`, `roles`, `ideas`, `references`, the adapter, the other caps and the day caps.

`evaluate` takes the rules as a new input, `room_rules`, from Runner's own store (decision 5), never from `policy.json` or a task. Missing input means no rules. Malformed input makes the room unusable (decision 9), never unrestricted. **Monotone by construction:** for any local policy and any rules, the effective room is never wider than the local room on any field. A property test holds this over generated inputs (RP-03).

The run's facts gain `room_rules: { revision }`, present only when the room's revision is above 0. Every other room's facts and facts key stay exactly as on `main`, as `ideas` and `references` did. The effective tools, hosts, toolchains, outputs and cap are already facts, so a decision binds them. Runner writes the rules to nothing but its own state: `policy.json` is never rewritten.

### Decision 5. Delivery: how rules reach a Runner and what binds them

**Architect.** *Recommended:*

1. **A revision on every task read.** `get_task` gains `runner_rules_revision` (an integer, 0 for none, or null when the server can't read its own record of the room's rules: unknown, never none, per the architect's [ruling 98](RULINGS.md#ruling-98)) from the same Durable Object read as the task. Every evaluation, every check-in and the reads before publication and submission already fetch the task afresh. So each knows, from one consistent snapshot, which revision is current.
2. **A dedicated read.** `GET /v1/workspaces/{ws}/runner-rules` (`getRunnerRules`) answers `{ workspace_id, revision, schema, rules }`. For an agent it needs the new capability `get_runner_rules`.
3. **A nudge.** The inbox event `runner_rules.changed` makes Runner read and confirm even when no task is offered, so an idle online machine reaches **Applied** within one poll. Runner records the event before acknowledging it, as for `role.invited`. Inbox events are durable, so an offline machine finds the event when it comes back. No start-up sweep is needed.
4. **Runner's store.** Runner keeps, per room, the highest revision it has stored, with the rules and their hash, in its state file beside the run records. It updates the store whole or not at all, and never in `policy.json`.
5. **Binding.** Runner takes an answer only if `workspace_id` is the room it asked about, `schema` is one it knows, and `revision` is at least the revision `get_task` or the inbox event named. A lower revision than the one stored is ignored (`rules_stale`) and never confirmed. The same revision with different content is `rules_invalid` (decision 9). When a task read names a revision above the stored one, Runner reads the rules **before** it evaluates. If that read fails, the task waits, like `authority_stale`, and nothing runs on older rules.

A rules answer travels over Runner's signed, TLS connection to its gateway, like the task itself. It isn't signed separately, because it can only narrow (decision 9).

### Decision 6. Confirmation: Applied, Couldn't apply, Pending

**Architect.** *Recommended:*

- **The command.** `POST /v1/workspaces/{ws}/runner-rules/confirmations` (`confirmRunnerRules`), capability `confirm_runner_rules`, takes `{ revision, outcome: "applied" | "not_applied", code }` with an idempotency key. Only an agent taking part in the room, for itself, may send it; a person gets `not_allowed`. `crates/core` refuses a revision above the room's current one (`invalid_argument`) and a code outside the fixed list. It writes the agent's row in `runner_rules_status` (`agent_id`, `applied_revision`, `failed_revision`, `failed_code`, `updated_at`), moving each revision only forward. It records no room event, since confirmations would flood History, and it moves no `policy_version`. A protective count of 60 confirmations per agent per room per 10 minutes answers `rate_limited` past it.
- **When Runner says Applied.** Only after the revision is stored durably (decision 5) **and** every active run in that room has passed a check-in under it, or been stopped by one (decision 8). "Applied" therefore means that from now on nothing runs in this room on that machine under older rules.
- **When Runner says Couldn't apply** (`not_applied`): codes `runner_update_needed` (a `schema` or field this Runner doesn't know) and `rules_invalid` (an answer that fails Runner's own check). While a revision isn't applied, the room is unusable on that machine (decision 9).
- **Status, derived at read, for the room's current revision R:** **Applied** when `applied_revision = R`; **Couldn't apply** with its code when `failed_revision = R`; otherwise **Pending**, which covers an offline machine, an older pairing without the capability, and a Runner that hasn't got there yet. Podster never shows Applied for a revision the agent hasn't confirmed, and never shows a rule as enforced. The words say it's **reported by Runner** (decision 9).
- **The status read.** `GET /v1/workspaces/{ws}/runner-rules/status` (`listRunnerRulesStatus`) gives the owner and human admins one row per agent taking part: agent ID, status, code, the confirmed revision and time. `GET /v1/workspaces/{ws}/runner-rules/status/{agent}` gives one agent's row to that agent's controller (decision 1).

### Decision 7. What the room sees, and what it must never see

**Architect,** with the agent sheet's effective policy left to the **Owner** (question 1). *Recommended:*

- **The room sees,** per agent: the status, its code, the confirmed revision and time. Nothing else.
- **The room never sees** the machine's name, OS, Runner version, local policy, effective policy, mode, tools, hosts, caps, trust records, whether the room is configured locally, or the local repository. The demo already says to the room's owner: "You don't see Sam's machine, model key or spend." Here, "Runner needs an update" is the only fact about the machine the room learns.
- **The agent's controller sees,** on the agent sheet for each room: the room's rules and revision, the status, the room's linked repository, and a flag when it changed since the machine last confirmed it ("Changed. Confirm it in your terminal"). Room state alone can't give that flag: Podster holds the room's linked repository, but nothing records when the machine last confirmed it. The flag needs a field Runner reports, sent with its confirmation, stored per agent and shown only to the controller. Whether the sheet also shows the **effective** policy depends on Runner reporting it, which is question 1.
- **The confirmed repository. Architect's ruling, 2026-12-14** ([ruling 103](RULINGS.md#ruling-103)):
  1. With `applied` only, `confirmRunnerRules` takes `repository: { provider_repo_id } | null`: the repository the machine's owner last confirmed at the terminal for the room, from `policy.json`'s `rooms[].repository`, by GitHub's numeric ID only, never the full name or a URL. Left out, it isn't reported. With `not_applied`, or out of range (1 to 2^53 − 1), it's `invalid_argument`.
  2. The room stores it in `runner_rules_status.confirmed_repo_id`, nullable, added by its own forward-only room step (`runner_rules_repo`), which merges alone. Each Applied replaces it, at the same revision too; a Couldn't apply leaves it. `getRunnerRulesStatus` returns it as `confirmed_repository_id` only where it returns `effective`: to the agent's controller, decided in Rust from current state, never to the room. Today's attention read carries it the same way.
  3. The web flags **Changed. Confirm it in your terminal** only when all three hold: the status is Applied, a repository ID was reported, and the room's ready linked repository (`readRoomRepository`) has another ID. The room's own repository name shows as text, never as a link.
  4. Runner owes `applied` again for its current revision whenever its local repository for the room isn't the one Podster took last, with a new key each time, so the flag clears once the owner confirms the new repository at the terminal. Older pairings never send it, and their rows show no flag.
- **Runner shows the effective policy locally** in every case: `podster explain` and the ask at the terminal name the room's revision and which rules narrowed the run ("workroom rules r4: approval required; shell off; 2 sites removed"), as codes and counts.

### Decision 8. Active runs, reruns and publication

**Architect.** *Recommended:*

- **The next evaluation uses the new rules.** With `require_attended` set, a task in a room whose local mode is unattended asks at the terminal at its next evaluation. That's the issue's first acceptance criterion, RP-01.
- **An active run at its next check-in.** If the room's revision changed, the check-in reads the rules first, then evaluates. The run goes on only if the decided facts still fit inside the fresh ones: tools, hosts and toolchains each a subset; outputs `hold`, or `share` with fresh `share`; the run-time cap no higher than the fresh one; every other fact equal; and an unattended decision still evaluating to `run`. `room_rules.revision` is left out of that comparison. Otherwise the run stops with `policy_changed` and the task is evaluated afresh, which may ask, the existing stop-and-reconsider path. A stop keeps the existing guarantees: the process tree is confirmed stopped before anything is released, and nothing is pushed.
- **Widening mid-run never widens the run** ([ruling 49](RULINGS.md#ruling-49)). A removed restriction lets the run go on under the facts it was decided on. The wider rules apply from the next run, and then only up to the local policy (the issue's third acceptance criterion).
- **Before publication and submission.** The fresh `get_task` Runner already makes before pushing and before `submit_task` also brings in a newer revision first. With `outputs_review` set by then, the commit, push, pull request and words are held for the owner's review even if the run was decided to share. The rule applies the moment it reaches the machine, not only to runs that start later.
- **Confirmation waits for the check-in** (decision 6), so a room's Applied never runs ahead of a run still going on older rules. The longest gap is one check-in interval, 60 seconds. A run cut off from Podster stops at the existing grace period.

### Decision 9. Failure and security

**Architect.** *Recommended:*

- **The stricter-of rule is the security boundary.** Every field narrows. The effective policy is computed only on the machine, from the local policy as the ceiling. So a stale, replayed, forged or compromised answer can at worst narrow or deny runs. It can never add a tool, host, mode, acknowledgment or repository. That's why the answer needs no signature of its own.
- **Stale and out-of-order answers.** Runner keeps the highest revision per room and ignores a lower one. A later legitimate revision that lifts a rule is taken, and lifting is still bounded by the local policy.
- **Downgrade attempts.** An older Runner, or one that hasn't read the rules, can't be made to look compliant: its status stays Pending. A compromised server that strips every rule gives back exactly what the machine owner already allowed, which is today's behaviour. An agent can't set or clear rules (`person_only`), and can confirm only for itself. A modified Runner can still report Applied falsely: the status is the Runner's report, not proof, and the words say so. The only server-side teeth would be gating new work on confirmation (question 2).
- **Unknown or malformed rules fail closed.** A schema or field Runner doesn't know, or an answer that fails its check, makes the room unusable on that machine. No new run starts: an offer is declined and an accepted task that isn't running is released, with `runner_rules_unsupported`. An active run stops at its next check-in. Runner confirms `not_applied` with the code and tells the owner in the terminal to update. A failed read, as opposed to a bad answer, only leaves the task waiting.
- **A room that loosens mid-run** is decision 8: the running run keeps its narrower facts.
- **Agent content never becomes policy.** Only `setRunnerRules`, by a person with `ManageRoom`, writes rules. Task text, messages, deliverables, the Brief, A2A offers and artifact labels are never read for rules. The `get_task` field is an integer from room state. The rules answer has a fixed schema, and Runner refuses unknown keys. No agent tool writes rules.
- **Logs carry IDs only.** Runner logs `room_rules.read`, `room_rules.applied` and `room_rules.not_applied` with the room ID, revision and code. The server's request logs carry route, room, agent and status. Neither ever logs a host name, a tool list or rule values. The event and inbox payloads are IDs and a revision.

### Decision 10. Contracts

**Architect.** *Recommended:* one contract PR that merges alone:

- `getRunnerRules` and `setRunnerRules` (`GET`/`PUT /v1/workspaces/{ws}/runner-rules`). `PUT` takes the five fields and `policy_version`, and answers like `GET` with the new `policy_version`. Errors: `not_allowed`, `person_only`, `version_conflict`, `workspace_archived`, `invalid_argument`.
- `confirmRunnerRules` (`POST …/runner-rules/confirmations`). Errors: `not_allowed` (a person, or an agent not taking part), `invalid_argument`, `rate_limited`.
- `listRunnerRulesStatus` and `getRunnerRulesStatus` (`GET …/runner-rules/status`, `…/status/{agent}`).
- `get_task` / `getTask` gains `runner_rules_revision`.
- The room event `runner_rules.changed` and the inbox event of the same name.
- Capabilities `get_runner_rules` and `confirm_runner_rules` in `capabilities.yaml` and the gateway's `capabilities.ts`, appended to both `RUNNER_CAPABILITIES` lists and to `STORED_CAPABILITY_BITS` (new pairings only). Both are listed only to a Runner pairing that holds them, and only while the gateway's `RUNNER_ROOM_RULES` is exactly `"true"`: staging first, as `RUNNER_REFERENCES` was. People reach the rules through the web, never an MCP tool.

### Decision 11. Migration, erase lists and lifecycle

**Architect.** *Recommended:*

- **One forward-only room step,** the next free one at merge time, creating `runner_rules` and `runner_rules_status`. No backfill: no row reads as revision 0. The migration PR merges alone and is tested against a populated room ([ruling 81](RULINGS.md#ruling-81)'s rule).
- **Erase:** both tables join their feature's `ERASED` list, so room deletion's 7-day erase empties them and `room-erase.spec.ts`'s completeness test covers them. Neither holds a person ID; the actor sits in the event, as for every settings event.
- **Departure:** when an agent leaves the room or is removed, its `runner_rules_status` row is deleted in the same transaction. It comes back as Pending if it rejoins.
- **Archive:** rules can't be changed while archived. Confirmations are still taken, since they're state about the machine, but no runs happen there.
- The PR that adds the departure delete and the erase entries is built and reviewed against [the lifecycle checklist](../security/lifecycle-checklist.md).

### Decision 12. Acceptance checks and build order

**Architect.** *Recommended:* the checks in [section 5](#5-acceptance-checks) and the slices in [section 6](#6-build-plan). The issue's four criteria are RP-01 to RP-04.

## 4. Screens

The demo has neither a Runner-policy section nor a sync state. **The demo needs these screens before the web slice,** added on a branch by a design agent under the 2026-12-03 standing approval. This proposal doesn't build them.

1. **Settings › Rules, new section "Podster Runner".** Switches for **Require approval before each run**, **Allow commands (shell)** and **Owner checks each run before it's sent**. The existing **Websites agents can reach** and **Longest run you accept** stay where they are, with their meaning for Runner made plain. A fixed line: "These apply to agents run by Podster Runner. They can only narrow what each machine already allows. Podster can't enforce them on other agents." The save bar adds: "Machines apply it when they next check in."
2. **Settings › Rules, "Machines" list** (owner and human admins): one row per agent with **Applied**, **Pending** or **Couldn't apply · Runner needs an update**, and the time. The line under it says the status is what each agent's Runner reports. No machine names.
3. **Your agents › agent sheet, per workroom:** under each role's room, the room's rules (revision and a one-line summary), the status, the linked repository with a **Changed. Confirm it in your terminal** flag, and, if question 1 is approved, the effective summary.
4. **Team › agent page (the room's view):** a status chip beside "What it may do here", nothing about the machine.
5. **A machine-card state** for Couldn't apply, reusing the demo's existing "Runner needs an update" trouble card.

**Gaps between the demo and the specs, raised here:** the agent sheet says "Each workroom's owner can allow more sites", and the Rules tab has **Ask me when an agent needs a new site**. For Runner, a room can only narrow sites (issue 1046, RUNNER.md), so that wording would be wrong (question 4). [Ruling 89](RULINGS.md#ruling-89) (4) settled it, and the demo now matches: the Rules tab has no switch asking the room about new sites, its sites list says the rules can only take sites away, and the agent sheet says a new site is asked of the machine's owner. How that request travels is designed in [section 12](#12-site-requests-to-the-machines-owner).

## 5. Acceptance checks

None of these has run. Each names where it runs.

| ID | Check | Where |
| --- | --- | --- |
| RP-01 | **(Issue criterion 1.)** Hari's local policy has Hello World `unattended`, with the trust statement accepted. The room's owner turns on **Require approval before each run**. After the next check-in, the next run asks at the terminal. Another room on the same machine runs unattended as before, with its facts and facts key unchanged. | Runner unit tests; gateway `runner-core` spec against the real API; staging on the owner's machine |
| RP-02 | **(Issue criterion 2.)** An offline machine stays **Pending** until it confirms the exact current revision. Confirming an older revision leaves it Pending. Confirming a revision above the current one is refused. No read shows Applied for an unconfirmed revision. | `crates/core` and API tests; runner-core spec |
| RP-03 | **(Issue criterion 3, widening.)** Removing a restriction restores only what the local policy allows. A property test over generated local policies and rules finds the effective room never wider than the local one on any field. | Runner unit tests |
| RP-04 | **(Issue criterion 3, invalid and out-of-order.)** A lower revision after a higher one is ignored and not confirmed. An unknown schema or field, or a malformed answer, gives `not_applied` with its code, declines or releases with `runner_rules_unsupported`, and runs nothing in that room. None of these widens anything. | Runner unit tests |
| RP-05 | **(Issue criterion 4.)** A narrowing that the active run no longer fits stops it at the next check-in (within `CHECK_IN_MS`), confirms the process tree stopped, and re-evaluates. A widening mid-run leaves the run on its decided facts. Applied is sent only after that check-in. | Runner unit tests; runner-core spec |
| RP-06 | Tools and network: a room without `shell` removes commands and toolchains. The egress proxy's hosts are exactly the intersection. A host only the room lists stays blocked. | Runner unit tests |
| RP-07 | Outputs: with `outputs_review`, the words, commit, push and pull request are held even with local `share` and the public-sharing acknowledgement. Set after a run ends but before submission, it still holds them. | Runner unit tests; runner-core spec |
| RP-08 | Acknowledgments: a `PUT` naming any acknowledgment field is `invalid_argument`. A Runner answer carrying one is `not_applied`. Lifting `require_attended` without the local trust statement still asks. | API tests; Runner unit tests |
| RP-09 | Repository: the rules can't carry one. A changed room repository shows the flag to the agent's controller, and Runner still asks at the terminal before writing it. | API tests; Runner unit tests |
| RP-10 | Authority: the owner and a human admin can set rules. A member gets `not_allowed`, and an agent of any preset gets `person_only`. A stale `policy_version` gets `version_conflict`, and an archived room `workspace_archived`. | `crates/policy` and API tests |
| RP-11 | Visibility: the room's status read holds only agent ID, status, code, revision and time. An agent's controller outside the room reads that agent's row and the rules. Anyone else gets `not_allowed` or `workspace_not_found`. | API tests |
| RP-12 | Agent content: a task, message or deliverable that writes rule-like text (JSON, "require_attended: false", a host) changes no rule, no fact and no status. | API tests; Runner unit tests |
| RP-13 | Logs: marker host names and tool lists seeded into rules appear in no Runner or server log line. | Runner unit tests; API log test |
| RP-14 | Lifecycle: the room erase empties both tables, and the held marker `runner_rules_held` (`room-erase.spec.ts`). Agent removal deletes its status row and held marker. The migration runs on a populated room with existing data intact. | API tests |
| RP-15 | Older pairings: a pairing without the capabilities reads no rules, logs `pair_again_for_room_rules`, and shows Pending. Rooms without rules behave exactly as on `main`. | Runner unit tests; API tests |
| RP-16 | The Runner test pre-release, on the owner's machine against staging, passes RP-01, RP-02 and RP-05. | Staging, owner's machine |
| RP-17 | *(Only if question 2 is approved.)* An agent that has confirmed in a room before can't `accept_task` there while the current revision isn't applied (`runner_rules_pending`). It can once it confirms. Since [ruling 105](RULINGS.md#ruling-105), the same holds for an agent that never confirmed there whose accept proves a Runner pairing holding `get_runner_rules`. MCP agents, pairings without `get_runner_rules` and rooms without rules aren't held. | API tests; gateway runner-rules spec; runner-core spec |

## 6. Build plan

Each slice is its own PR. Slices 2 and 3 change `packages/contracts` or add a room step, so each merges alone (the contracts rule is merge order).

0. **This design,** ruled by the architect, with the owner's answers to section 7.
1. **Demo screens** (section 4), by a design agent, merged after an independent spec review.
2. **Contract** (decision 10).
3. **Room migration** (decision 11).
4. **Pure Rust:** `crates/core::runner_rules` (validation, revision, forward-only status) and `crates/policy` (set, read, status read, confirm). RP-02's core part and RP-10 run as unit tests.
5. **Server and gateway:** the routes, the event and its `event-labels.ts` label, the inbox event, `get_task`'s field, the departure delete, the erase entries, the capabilities behind `RUNNER_ROOM_RULES`, and RP-02, RP-08 to RP-14 as API tests. The web suite runs because an event is added, and e2e run-local runs because agent tools change. Deployed to staging through `scripts/deploy-staging`.
6. **Runner:** the store, the read and confirm, `effectiveRoom`, the `room_rules` input and fact, the check-in comparison, the publication and submission check, the fail-closed path and the logs. RP-01, RP-03 to RP-07, RP-12, RP-13 and RP-15 run as unit tests, and RP-01, RP-05 and RP-07 in the gateway's runner-core spec. The gateway suite runs with it.
7. **Web,** following the demo: Settings › Rules, the Machines list, and the agent sheet.
8. **Security review** of slices 5 and 6: the stricter-of rule, the fail-closed paths, the confirmation and the visibility split.
9. **Runner test pre-release** under the test tag, after slice 5 is on staging; then RP-16 on the owner's machine.

### The server slice as built (issue 1046, slice 5)

Ruled by the architect ([ruling 89](RULINGS.md#ruling-89)) and built as above, with these details, which the server-slice gates (1) to (6) required:

- **Gate (1), who confirms.** `confirmRunnerRules` is taken only through the agent's own Runner pairing. The gateway names the plugin agent and the capability (`runner_pairing` in its assertion) on its own run of `confirm_runner_rules`, which it runs only for a plugin agent on a pairing's host. The room then asks the agent's Principal, in Rust, whether its pairing is activated, its connection active, and it links exactly that plugin agent now (`podster_policy::runner_rules::authorize_paired_confirm`). Anything else, the same agent's MCP or other credential included, gets `not_allowed`, and a stored answer isn't replayed to it.
- **Gate (2), the accept gate.** `acceptTask` runs core's `accept_gate` in its own Workspace transaction: an agent that confirmed in the room before gets `runner_rules_pending` until it applies the current revision. Since [ruling 105](RULINGS.md#ruling-105), so does an agent that never confirmed there whose accept proves a Runner pairing holding `get_runner_rules`: the gateway names that capability (`runner_pairing`) on `accept_task` only for a plugin agent on a pairing's host holding an active grant of it while `RUNNER_ROOM_RULES` is on, and the room asks the agent's Principal before the accept's transaction whether its pairing is activated and links that plugin agent now, at this credential's generation (`podster_policy::runner_rules::proves_rules_reader`). The claim can only hold an accept, never let one through.
- **Gate (3), control.** "Controls the agent" for `getRunnerRulesStatus` and its `effective` is decided from the gateway's current membership read (`admin_orgs`, on every request) against the organization the room holds the agent in.
- **Gate (4), departure.** Every path that removes an agent from a room (`remove_member`, then the departure rules) deletes its `runner_rules_status` row in the same transaction. Built and reviewed against [the lifecycle checklist](../security/lifecycle-checklist.md) in the PR.
- **Gate (5), the protective count.** The 60 confirmations per agent per room in 10 minutes are counted in the room Durable Object's **memory only**. A restart or eviction resets the count, so it bounds a burst, not a total. It isn't authority: the status row only ever moves forward, whatever the count.
- **Gate (6), the table CHECKs.** The step's CHECKs (`0118_runner_rules.sql`) are looser than core's `RunnerRules::from_stored`: they hold types, ranges and character sets, not the canonical order, uniqueness or the host grammar. Only the server writes these rows, and only from core's decisions. A row the CHECKs let through but core couldn't have written is refused on every read (`internal_error`), never read as "no rules".
- **The event carries IDs only.** `runner_rules.changed` is one room event, delivered to every agent taking part and no person, with no revision: an agent reads the revision with `getRunnerRules`, and a task read carries `runner_rules_revision`. Its audit row holds the old and new revision, never a rule, a host or a tool.
- **The switch.** The gateway's `RUNNER_ROOM_RULES`, exactly `"true"`, is on for staging alone since [ruling 113](RULINGS.md#ruling-113), after the security review; every other environment, production included, stays unset. Before switching it off, clear each room's rules (or have its agents confirm) while it's still on, or an agent that confirmed before stays held at accept. Runner pairings made while it's on get both tools as host defaults; Runner itself asks for them only from its own slice. Since the web slice, the gateway also answers people's four routes (`getRunnerRules`, `setRunnerRules`, `listRunnerRulesStatus`, `getRunnerRulesStatus`) 404 `not_found` while it's off, before the API, so the web shows its screens only while it's on.

### The web slice as built (issue 1046, slice 7)

Following `apps/demo`'s Runner policy section (`rpSection`, `rpRoleBlock`, `rpAssignNote`):

- **Settings › Rules › Podster Runner,** between What agents may do and Reviewing and approving: the three switches, **Longest run you accept** (no limit, 30 minutes, 1 hour, 2 hours) and **Websites agents can reach**, saved together through `setRunnerRules` at the room's policy version, with the demo's save bar ("Machines apply it when they next check in"). The owner and human admins get controls when `getRunnerRules` sends `can.change` and `policy_version`; everyone else taking part reads the values. Turning shell off keeps the room's other tools. The demo's Websites and Runs rows show only here, as Runner's rules. The demo's **Offer a task back after an agent is away** isn't built: no rule backs it. The demo no longer has **Ask me when an agent needs a new site**: PR 1127 removed it under ruling 89 (4), because a Runner agent's request for a site goes to its machine's owner, and a room's rules can only take sites away.
- **Machines,** for the owner and human admins: one row per agent taking part, named from the viewer's own agents or by ID, with Applied, Pending or Couldn't apply and when it last reported, and the demo's line that status is what each Runner reports. Hidden at revision 0.
- **Your agents › agent sheet,** per current workroom, from `getRunnerRulesStatus`: the revision and status, the rules in one line and the room's linked repository (from `readRoomRepository`, hidden when there's no link or the read is refused; PR 1125) where the viewer is in the room, and what its Runner reported applies there (mode, commands, outputs, run limit and a count of sites). The server sends that last part only to the agent's controller (ruling 89 (1)). Nothing shows while the switch is off or the room has no rules. Beside the repository, **Changed. Confirm it in your terminal** shows under decision 7's [ruling 103](RULINGS.md#ruling-103): only to the controller, the one `confirmed_repository_id` reaches, when the status is Applied and the ID its Runner reported isn't the room's ready link's, with the demo's line that Runner asks before it writes or checks out the new repository.
- **`runner_rules_pending`:** the owner's and human admins' assign menu notes an agent that can't accept until its Runner confirms the current revision (offering still works; the API refuses the agent's accept), and the accept answer has its own words.
- **Team › agent (PR 1125, section 4, item 4):** for the owner and human admins only, a status chip beside the agent sheet's "Workroom access" heading, from `getRunnerRulesStatus`: "Runner rules, revision N" with Applied, Pending or Couldn't apply (and its reason), and the demo's tooltip that its Runner reports it. Nothing about the machine shows. It's hidden at revision 0, while the switch is off, and on any refusal or failure.
- **Today › Couldn't apply (item 5):** for the agent's controller, the demo's `rpCard`, one per room, from `listRunnerRulesAttention` (`apps/web/app/(shell)/attention/runner-rules-cards.tsx`): "Runner found the rules invalid" for `rules_invalid`, otherwise "Runner needs an update" with the update command and **I updated**, which reads Today again. Runner confirms on its own; the card decides nothing.

### Today's attention read (issue 1046)

The demo's Today cards for a controller (`rpHoldCard`, `rpCard`) need, across rooms, the agents they control that a room's rules hold. One person-only read gives that: `GET /v1/me/runner-rules/attention` (`listRunnerRulesAttention`), behind the gateway's `RUNNER_ROOM_RULES` like people's other Runner rules routes.

- **Rows:** an agent whose Runner confirmed in the room before and hasn't applied its current revision, the case core's `accept_gate` refuses on the status row alone (`pending` or `not_applied`). Nothing in a room with no rules or an archived room is listed. An agent that never confirmed is listed as `pending` once the accept gate has held it as a proven Runner pairing holding `get_runner_rules` ([ruling 105](RULINGS.md#ruling-105) and its amendment), and only then; an agent that never confirmed and was never held so, an MCP agent included, isn't listed. Since only the accept's own request proves the pairing, the room keeps a durable marker of that hold:
  - **The held marker.** `runner_rules_held` (room step `runner_rules_held`, `0130_runner_rules_held.sql`): one row per agent, with its ID, when it was first and last held and the revision it was last held at. Nothing else: no plugin agent, no pairing, no capability name.
  - **Written** in a small transaction of its own right after the refused accept, since the refusal itself rolls back and writes no task state, event or outbox. That transaction decides again from the room's state now: an agent taking part, with no status row (core's `marks_held`), in a room with rules. It's a state row, not an event: it's no room fact a member reads, and only this read uses it. A failure to write it is logged by the room's and agent's IDs and changes nothing about the accept, which was already refused; Today misses the row until the agent's next held accept.
  - **Never authority.** The accept gate keeps deciding from the request's proven pairing and the status row now, and never reads the marker. The read passes the marker to core's `accept_gate` in place of the proven pairing, so a marked agent is listed exactly when the gate would hold its proven pairing.
  - **Removed** when a confirmation writes the agent's status row, either way (the row then speaks for it), when the agent leaves the room (the departure's transaction, with its status row), and with the room's erasure (`ERASED`). No backfill: an agent held before the step shows from its next held accept.
  - **Known limit.** The marker stays while the agent's Runner hasn't confirmed, even if its owner later revokes the `get_runner_rules` grant, which releases the hold on that credential: Today then shows Pending until the Runner confirms or the agent leaves the room.
- **Who sees a row:** only the agent's controller, by the rule `getRunnerRulesStatus` uses (gate (3)), and the row is that read's answer to them plus the room's ID and current name. A room's owner or admin who doesn't control the agent gets nothing here.
- **Where it comes from:** the listing read model (`membership_index`) only names candidate rooms, those where an agent of an organization the caller administers takes part. Each room then decides from its own state now, so a stale listing can miss a row but never add one.
- **Bounds:** at most 50 administered organizations and 50 rooms per read, asked in parallel, 3 seconds each; `truncated` and `incomplete` say what's missing. Only well-formed organization IDs count toward the 50, so a malformed one, which is skipped, never makes the answer `truncated`. A room that fails or doesn't answer in time is logged by its room ID and how it failed (an HTTP status, an error code, `timeout` or `bad_answer`), never its answer.
- **Web (Today):** `apps/web/app/(shell)/attention/runner-rules-cards.tsx` draws one card per room: `rpCard` (orange) for `not_applied`, `rpHoldCard` (neutral) for `pending`, from this one read. A 404 or 403 shows nothing; a failure, `incomplete` or `truncated` shows a quiet line and Today doesn't say it's all caught up. The row carries no room owner name or Runner version, so the cards say "Runner rules" and "its Runner" where the demo names Elena and Runner 0.9.2.

### The Runner slice as built (issue 1046, slice 6)

Built as decisions 4 to 9 say (`apps/runner/src/core/room-rules.ts`, `policy.ts`'s `effectiveRoom`, `parseRoomRules` and `factsFit`, and `lifecycle.ts`). Where the design left a behaviour open, Runner takes the more restrictive choice:

- **An older pairing in a room with rules runs nothing there.** A pairing without `get_runner_rules` can't read the rules, so a task whose `get_task` names a revision above 0 is declined, or released, with `runner_rules_unsupported`, and Runner logs `pair_again_for_room_rules` once. Rooms without rules (revision 0) run exactly as before. Its status stays Pending, as RP-15 says.
- **A revision Runner can't read waits, and stops a run.** A `runner_rules_revision` on `get_task` that isn't a whole number is never read as 0: the task waits (`rules_unavailable`). So does a failed rules read, or an answer that can't be tied to the room or to at least the revision named; none of these is confirmed. At an active run's check-in, the same failure stops the run (`policy_rules_unavailable`), which is then evaluated afresh.
- **Strict answers.** An unknown key, top-level or in `rules`, is `runner_update_needed`, like an unknown schema. Tools out of `TOOLS`' order, hosts unsorted or repeated, and anything else core wouldn't have written are `rules_invalid`.
- **The stored revision wins over a lower one named later.** Runner keeps applying the highest revision it took, even when a task read names a lower one, 0 included. `forget` keeps the rules record, since it belongs to the rooms, not to a task.
- **The summary's `attended`** is true when the effective mode asks or the machine's owner hasn't accepted the trust statement for the room, since either way runs there ask first.
- **Confirmation before accepting.** Runner sends a confirmation owed for the room just before `accept_task`, so the accept gate ([ruling 89](RULINGS.md#ruling-89) (2)) doesn't hold it on a revision it already applied. A `runner_rules_pending` refusal has the task evaluated afresh at the next pass. A confirmation Podster refuses is dropped and logged by code, not resent; any other failure is retried with the same key.
- **The check-in fit** (decision 8) is used only where the decided or the fresh facts name room rules. Everywhere else a check-in compares the facts exactly, as before. A check-in that breaks for any other reason (a record that can't be saved, grants that can't be read) stops the run (`check_in_failed`) rather than leave it unsupervised.
- **Applied waits for held runs too.** A run held until its stop is confirmed (an orphan after a restart, or a stop not yet confirmed) may still be going under older rules, so `applied` isn't sent for the room until that stop is confirmed.
- **Sharing is checked again where it can be.** Before a work log or an idea goes, Runner reads the task afresh, and rules that now ask for review keep them back (`work_log_review_required`, `idea_review_required`). Before a push it hasn't the owner's yes for, a failed task read waits (`publish_task_unreadable`) rather than push on the rules stored before. **The limit:** once a submission's sharing is decided and its key stored, a retry of `submit_task` under that key sends the same body, so a rule that reaches the machine between a lost answer and its retry doesn't change the words already sent once.
- **Confirmations belong to a pairing.** `forget`, or another agent's record found at start, keeps the rooms' rules but resets what was confirmed and owed, and the new agent owes a confirmation of the revisions it holds, as itself. An applied confirmation's summary is stored with its key before it's first sent, so a retry sends the identical body.
- **Refused reads aren't retried in a loop.** A room the inbox flagged is read at the next pass; a refusal (a 4xx other than 429) or an answer Runner can't read drops it from the list, and only a transient failure is tried again. Its next task reads the rules afresh anyway.

Runner logs `room_rules.read`, `room_rules.applied` and `room_rules.not_applied` with the room's ID, the revision and a code, never a host, a tool list or a rule's value. The gateway's runner-core spec runs RP-01, RP-05 and RP-07 against the real API with `RUNNER_ROOM_RULES` on; the Runner unit tests run RP-01, RP-03 to RP-07, RP-12, RP-13 and RP-15. RP-16, on the owner's machine against staging, hasn't run.

## 7. Questions for the owner

Only product calls. Everything else above is the architect's.

1. **Effective policy on the agent sheet.** Showing it in the web means Runner sends Podster a summary of the machine's local settings. *Recommended:* yes, narrowly. With each confirmation, Runner reports the effective values of the fields a room governs: attended or unattended, shell on or off, outputs held or shared, the run limit in minutes, and the **number** of allowed sites, never their names. Only the agent's controller and their organization's admins see it, never the room. Host names, paths, caps, organizations and trust records never leave the machine.
2. **Hold new work until a Runner confirms.** *Recommended:* yes. In a room with rules, an agent that has confirmed there before can't accept a task while the current revision isn't applied (`runner_rules_pending`, RP-17). That gives "unconfirmed isn't enforced" some teeth without blocking MCP agents. Covering every Runner pairing, older ones included, needs an assertion claim marking Runner pairings, also owed for the work log ([ruling 75](RULINGS.md#ruling-75)). Extend it when that claim exists.
   - **Addendum (architect, 2026-12-14, [ruling 105](RULINGS.md#ruling-105)):** the claim exists ([ruling 104](RULINGS.md#ruling-104)), so the extension applies now. In a room with rules, an agent whose proven Runner pairing holds `get_runner_rules` is held at accept with `runner_rules_pending` until it has applied the current revision, whether or not it confirmed there before. MCP-only agents, rooms without rules and pairings without `get_runner_rules` are unchanged. Today's attention read is to list such an agent that never confirmed as Pending. That row is owed in a later slice with a room migration (amendment to ruling 105, review of PR 1239), since it needs a durable marker. Until then the hold shows only as the accept's `runner_rules_pending` refusal (see "Today's attention read"). *Update 2026-12-14:* built with the room step `runner_rules_held`: a held accept by a never-confirmed proven pairing leaves an ID-only marker, and Today lists that agent as Pending to its controller only (see "Today's attention read"). **Known limit (security review of PR 1239, accepted):** before an agent first confirms, the hold is per credential, not per agent. A Runner-paired agent that never confirmed can still accept over MCP or another credential, or after its owner revokes the `get_runner_rules` grant. Once it has confirmed, its status row holds it on every credential.
3. **Which rules, for now.** *Recommended:* the issue's list plus the demo's **Longest run you accept**, as in decision 3. Narrowing spend, reference reads, ideas or specialists from the room can follow later on the same pattern, each as a new schema.
4. **The demo's site wording.** *Recommended:* change "Each workroom's owner can allow more sites" to "can narrow the sites", and send **Ask me when an agent needs a new site** to the machine owner, since only they can add a site. The specs win over the demo here.

## 8. Out of scope

- Any rule that adds a permission, sets unattended mode, accepts an acknowledgment, or names a repository.
- Rules for agents that aren't Runner (MCP, A2A). Podster can't enforce them there, and the screens say so.
- Narrowing spend, day caps, organizations, references, ideas or specialists (question 3).
- Rewriting `policy.json`, or any change to `setup`'s starter policy.
- Proving a Runner applied the rules. Status is Runner's report.
- Several machines per agent. One key per agent is unchanged.

## 9. Alternatives considered

- **Podster edits `policy.json` through Runner.** Rejected: the approved design makes the local file the machine owner's alone, and a server write path into it is the widening risk the issue rules out.
- **Embed the rules in every `get_task`.** Rejected: it shows the rules to every task reader through a route people and MCP agents use, and a room with no offered task would never sync. One integer on `get_task` plus a dedicated read keeps both the binding and the scope.
- **Sign the rules separately.** Not needed: an answer can only narrow, so a forged one can't widen (decision 9).
- **Stop every run on any rule change.** Rejected for widening ([ruling 49](RULINGS.md#ruling-49)): a lifted rule would stop work for nothing.
- **Server-side enforcement only.** Not possible: attended mode, tools, hosts and local review all happen on the machine. The server's part is the accept gate (question 2).

## 10. Cost and risks

No cloud resource, secret or domain. One room migration and one new gateway variable, set for staging alone, as `RUNNER_REFERENCES` was.

| Risk | Mitigation |
| --- | --- |
| A rule widens a machine | Every field narrows, and Runner computes the effective policy with the local policy as the ceiling. RP-03 |
| A stale or forged answer | Highest revision per room. The answer can only narrow. RP-04 |
| An unknown field from a newer server | Fail closed, `not_applied`, update prompt. RP-04 |
| The room sees too much of a machine | Status, code, revision and time only. RP-11 |
| An unconfirmed policy shown as enforced | Applied only for the exact confirmed revision, after a check-in, labelled as reported. RP-02, RP-05 |
| Too many confirmations | Forward-only state, no room event, a protective count |
| Older pairings stuck at Pending | Clear status, a `pair_again` log line. Question 2 limits the gate to agents that confirmed before |

## 11. What this design checked, and what it didn't

- **Read:** issue #1046; PR 1049 and [RUNNER-REFERENCES.md](RUNNER-REFERENCES.md); [ruling 49](RULINGS.md#ruling-49), [rulings](RULINGS.md) [83](RULINGS.md#ruling-83) to [86](RULINGS.md#ruling-86) and the builder rules in the session's brief; `CLAUDE.md`; [RUNNER.md](RUNNER.md) (status, lifecycle, run policy and budget, threat model, reference reads); [ACCESS-CONTROL.md](ACCESS-CONTROL.md) (room settings, setup facts); `packages/contracts/openapi.yaml`'s room-setting summaries (cycles, testing, deliverables, Design, Ideas); `apps/runner/src/core/policy.ts` (`RoomPolicy`, `RunFacts`, `evaluate`, the decision records), `lifecycle.ts` (check-in, `TRIGGERS`), `record.ts`, `state.ts`, `node/policy-file.ts`; `apps/api/src/workspace/room_delete.rs` (`erased_tables`); and the demo's Settings › Rules, Team › agent page, pairing **How it runs** step, and the agent sheet in `apps/demo/index.html`.
- **Not checked:** whether the Workspace DO can name which participants are Runner pairings (assumed not, hence question 2's form); the exact next free room step; the gateway's per-request capability listing for the new pair; and how the web reaches a controller's per-room status across rooms they're not in (the per-agent route is per room, so the sheet makes one call per role's room).
- **Nothing ran.** This is a document only.

## 12. Site requests to the machine's owner

Status: written 2026-12-12 for issue #1046's site-request slice. **The design is ruled:** the decisions in [12.11](#1211-decisions-for-the-architect) are Architect, accepted 2026-12-13 ([ruling 101](RULINGS.md#ruling-101)). **Build details stay Proposed:** the exact route shapes, field names, error codes, table layout and figures below may change in the build PRs, within those decisions. **The server slice is built** (table, `createRunnerSiteRequest`, `declineRunnerSiteRequest`, the limits, expiry and `site_requests[]` on `listRunnerRulesAttention`, behind the gateway's `RUNNER_SITE_REQUESTS`, on for staging alone since [ruling 113](RULINGS.md#ruling-113)); `packages/contracts` holds the built shapes. `closeRunnerSiteRequest` is built too, behind the same switch. Runner's side is built ([12.13](#1213-as-built-the-runner-slice)). The web's Today card is built too: the demo's `rpSiteCard`, "Add *host* on your machine" with the copy-able `npx podster config network` and **Leave it out** (`declineRunnerSiteRequest`), at most 3 per agent per room then "and N more", and one plain line for `site_requests_left_out`. The `runner_site_request.closed` inbox event is not built; [12.12](#1212-as-built-the-server-slice) records how the slice was built.

### 12.1 What's settled already

- **Rooms only narrow** ([ruling 89](RULINGS.md#ruling-89) (4)). A run reaches the local hosts, filtered to the room's list when it has one (decision 4). A host the room's list leaves out can never be reached in that room, whatever the machine owner does.
- **Only the machine owner adds a host**, on the machine. Podster can't change local policy ([RUNNER.md](RUNNER.md#run-policy-and-budget)), and a server write path into `policy.json` was rejected (section 9).
- **No yes/no from the API for a named host** (architect, 2026-12-12). An answer like that would let the machine owner test the room's list one host at a time, which ruling 89 (1) rules out, since a controller sees only a count. Runner already holds the room's rules, so it decides locally whether the room lists the host. The server carries only the request: the host and the task and run IDs.
- **The demo's card** (`rpSiteCard`, Today): "Add *host* on your Mac". It says that only the machine owner can add a site and that a workroom's rules can only narrow. A second sentence depends on whether the room lists the host. The card has a copy-able `npx podster config network` and one button, **Leave it out**. The card has no web Allow.

### 12.2 The flow

1. **The proxy refuses.** A task's `CONNECT host:443` to a host that isn't listed gets `host_not_listed` from the egress proxy ([RUNNER.md](RUNNER.md#the-egress-proxy-approved-2026-11-20)). Runner reads the proxy's decision stream while the run is going. Today it only counts decisions at the run's end. Nothing else triggers a request: the model gets no tool for it, and no task text, message or output is read for a host.
2. **Runner decides whether to ask.** It files a request only when all of these hold:
   - `isHost` takes the host. No other refusal code counts, so an IP literal, a bad name, a port or an address that isn't public never becomes a request.
   - The **local** list doesn't name it. If the local list names it and only the room's list leaves it out, the room forbids it, and the machine owner can't change that. Runner files nothing and says so locally (`podster explain`).
   - The host isn't covered by a local "leave it out" for the room (12.5).
   - Runner's own limits aren't reached (12.5).

   Runner also works out `room_lists` from the rules it has stored: `listed`, `not_listed`, or `no_limit` when the room has no list. The run carries on, without the site. A widening mid-run never widens that run ([ruling 49](RULINGS.md#ruling-49)).
3. **Runner files it.** `createRunnerSiteRequest` sends `{ task_id, run_id, host, room_lists }` with an idempotency key, through the agent's own Runner pairing. The room checks it and stores one row (12.3). No room event is recorded, the room's History doesn't change, and no room reader sees the row.
4. **The controller sees a Today card** from the attention read (12.6), worded from fixed templates. The host appears as inert text, and the second sentence comes from `room_lists`:
   - `listed`: "This workroom's rules list it, so once you add it, its next run here can reach it."
   - `not_listed`: "This workroom's rules don't list it, so even once you add it, runs here can't reach it unless the room's owner lists it too."
   - `no_limit`: "This workroom's rules don't limit sites, so once you add it, its next run here can reach it."
5. **The answer.**
   - **At the terminal** (new `podster config network`): Runner lists the room's open requests from its own state, with the task and the number of refused attempts, and offers:
     - **Allow for this task.** Kept in Runner's state file, not `policy.json`.
     - **Allow in this room.** The machine owner's own command adds the host to `rooms[].network` in `policy.json`, with the load-time checks and the 50-host cap.
     - **Leave it out.**

     Before an Allow, Runner shows the whole host again and RUNNER.md's warning that a listed host is a channel out of the task (CDN fronting included). It asks for a y/N. Runner then closes the row with the outcome (`closeRunnerSiteRequest`). Runner must call the close before it applies any allow (architect ruling 2026-12-13; to be built after [PR 1198](https://github.com/thachp/podster/pull/1198)), so a request the controller already declined on the web, which answers `declined`, is never widened.
   - **On the web**, the controller can only **Leave it out** (`declineRunnerSiteRequest`). The `runner_site_request.closed` inbox event this design first described was deferred on 2026-12-13 and doesn't exist (12.12 (1)). Runner learns of a web decline from the close's `declined` answer, or when it next files that host, and then drops the request from its list. A decline only narrows, so a forged or replayed one can't widen anything.
6. **Effect, on the machine only.** The room's effective hosts become (local hosts ∪ this task's allow-for-this-task hosts), filtered to the room's list when it has one. `effectiveRoom` gains a third input, the task grants, as `trusted_rooms` is an input. A grant applies from the task's next run. It ends when the task leaves the machine: submitted, released, cancelled, removed, or `forget`. Allow in this room changes only the local list. Neither choice ever touches the room's list.

### 12.3 What the server stores

One row per request in the room's Workspace Durable Object, table `runner_site_request`:

- **Fields:** `id` (`srq_` + random), `agent_id`, `task_id`, `run_id`, `host`, `room_lists`, `state`, `created_at`, `expires_at`, `closed_at`.
- **`run_id`** is a UUID that Runner makes. The server checks its form and nothing else.
- **`state`** is `open`, `added`, `added_once`, `left_out` (Runner's own Leave it out), `declined` (the web's), `expired` or `withdrawn`.
- **No free text, and no person ID.** The agent never supplies a reason, so no agent text reaches the card. The demo's sentence "It wants the time zone list…" has no source: it's a gap to raise (12.11, decision 4).
- **Host checked, never fixed up.** `crates/core` takes a host only in `isHost`'s exact grammar, the same as decision 3's: lower-case ASCII letters, digits and hyphens in each label, 1 to 63 characters a label, 253 in all, two labels or more, no IP address, no special-use top-level name, no trailing dot. Runner lower-cases the host and drops a trailing dot before it sends. The server refuses anything not already in that form (`invalid_argument`, naming the field, never the value). So the host stored is the host shown, and the host Runner checks.
- **`room_lists` is Runner's report.** The server stores it as given and never computes or checks it against the room's list. No route takes a host and answers from the room's list.

### 12.4 Who can see and answer

| Who | Create, close | Read | Decline (web) |
| --- | --- | --- | --- |
| The agent, through its own Runner pairing (`request_runner_site`, checked in Rust from current pairing state as for gate (1)), for a task it holds now in a room it takes part in | Yes | Only through the inbox event | No |
| The agent's controllers: admins of the organization the room holds the agent in, from the gateway's current membership read ([ruling 27](RULINGS.md#ruling-27), gate (3)) | No | Yes | Yes |
| The room's owner, admins, members and guests, unless they also control the agent | No | No (`not_allowed`, never a hint the row exists) | No |
| The same agent through another credential, MCP included | `not_allowed` | No | No |
| Public | Nothing | Nothing | Nothing |

"The machine owner" in the ruling is the agent's controller here. The server doesn't keep which person paired a machine: `pairing_session` holds the starter only until the next session starts. So the audience is the controllers, as for ruling 89 (1) and the attention read (12.11, decision 2).

### 12.5 Limits and expiry

- **Runner, before it files:**
  - at most 3 hosts per run;
  - at most 10 requests per room per day;
  - one request per host per task;
  - none for a host left out in that room in the last 30 days.
- **Server, durable.** Counted from the rows, not from memory, unlike gate (5).
  - One open row per agent, room and host. A repeat answers 200 with the open row, and no new card appears.
  - At most 20 open rows per agent per room (`rate_limited`).
  - At most 30 created per agent per room in a rolling 24 hours (`rate_limited`).
  - A host declined or left out in the last 30 days is refused (`site_request_declined`).
- **Expiry.** An open row expires at whichever comes first: 7 days, or the task leaving the agent (submitted, released, cancelled, or the agent removed). Reads filter expired rows out.
- **Deletion.** Closed and expired rows are deleted 30 days after closing. That happens at the room's next request write, so the table stays bounded without a new alarm.
- **Today.** Today shows at most 3 site cards per agent per room, then "and N more", so a flood can't bury other cards.

### 12.6 Contracts (Proposed)

One contract PR, merged alone:

- **`createRunnerSiteRequest`:** `POST /v1/workspaces/{ws}/runner-site-requests`.
  - Takes `{ task_id, run_id, host, room_lists }` and an idempotency key.
  - Answers 201, or 200 for an existing open row, with `{ request_id, state, expires_at }`.
  - Errors: `invalid_argument`, `not_allowed`, `task_not_found`, `rate_limited`, `site_request_declined`, `workspace_archived`.
- **`closeRunnerSiteRequest`:** `POST …/runner-site-requests/{id}/close`. Takes `{ outcome: "added" | "added_once" | "left_out" | "withdrawn" }`. Agent only, for its own row.
- **`declineRunnerSiteRequest`:** `POST …/runner-site-requests/{id}/decline`. People only (`person_only` for an agent), controller only.
- **Read:** `listRunnerRulesAttention` gains `site_requests[]`. Each item is `{ workspace_id, workspace_name, agent_id, request_id, task_id, task_title, host, room_lists, created_at, expires_at }`. `task_title` is present only when the viewer may read that task by existing policy, and null otherwise ("a task in *room*"). One fan-out serves both card kinds (12.11, decision 10).
- **Inbox event:** `runner_site_request.closed` `{ workspace_id, request_id, outcome }` to the agent. IDs and a fixed code only.
  - **Withdrawn (architect, 2026-12-14, [ruling 108](RULINGS.md#ruling-108)):** this event won't be built. Runner learns of a decline from the close's `declined` answer, or from `site_request_declined` when it next files that host.
- **Capability:** `request_runner_site`, appended to both `RUNNER_CAPABILITIES` lists and to `STORED_CAPABILITY_BITS`, so new pairings only ([ruling 84](RULINGS.md#ruling-84)). It's listed only to a Runner pairing, and never as a tool the model sees. Runner calls it itself.
- **Switch:** the gateway's `RUNNER_SITE_REQUESTS`, exactly `"true"`, on for staging alone since [ruling 113](RULINGS.md#ruling-113). Until then the people's routes answer 404 before the API, as for `RUNNER_ROOM_RULES`.

### 12.7 Migration and lifecycle

- **Room step:** one forward-only step, the next free one at merge time, that creates `runner_site_request`. No backfill. It merges alone and is tested on a populated room ([ruling 81](RULINGS.md#ruling-81)).
- **Erase:** the table joins the `ERASED` list, so room deletion's 7-day erase empties it (`room-erase.spec.ts`).
- **Departure:** removing an agent deletes its rows in the same transaction.
- **Archive:** an archived room refuses new requests and lets declines and closes through. Each of those only narrows.
- **Review:** the PR is reviewed against [the lifecycle checklist](../security/lifecycle-checklist.md).

### 12.8 Logs

- **Server:** route, room, agent, request ID, state and status code. Never the host.
- **Runner:** `site_request.filed`, `site_request.closed` and `site_request.skipped`, with the room, task and request IDs and a code. Never the host.
- **The host is shown only** to the machine owner at the terminal and to controllers on the card. The proxy's existing per-run counts are unchanged.

### 12.9 Threat model

| Threat | Controls |
| --- | --- |
| A prompt-injected agent floods requests | Only a proxy refusal triggers one, and the model has no tool. Runner's limits apply, then the server's durable limits and its one-open-per-host rule. A 30-day suppression follows a no. Today caps the cards. Residual: up to 30 cards a day per agent per room |
| A host string meant to phish on the card (`github.com.login-check.io`, a look-alike, punycode) | `isHost` grammar only, refused rather than normalized. Shown whole, in monospace, as plain text: never a link, never shortened, punycode kept raw with a fixed note (decision 12). No agent text. The card's verb is fixed ("tried to reach"). **No web Allow**, so a click can't widen anything. The terminal shows the full host again and asks y/N |
| A request used to pull the owner into opening an exfiltration channel | Allow for this task is offered first. The terminal repeats RUNNER.md's channel-out and CDN warning. A room's list still filters every grant |
| Testing the room's list one host at a time | No route answers for a host. The server never computes `room_lists`. Only a Runner pairing files, and the machine whose Runner holds the rules could already read them on its own disk. Residual: an organization admin who doesn't run the machine learns one bit per host the run itself tried (decision 3) |
| A compromised or forged server answer | The server has no Allow path. A decline, or a replayed one, only narrows. A wrong `room_lists` changes only the wording: Runner filters by the room's list at every evaluation |
| The room learns about the machine | No room read, no History event and no notification to room people. The table is outside every room-side projection (an API test checks this) |
| Storage growth | The caps, 7-day expiry and 30-day deletion keep it bounded |

### 12.10 Acceptance checks (none has run on staging)

**Built, 2026-12-15:** each check below has a test that runs in CI on main (PRs [1198](https://github.com/thachp/podster/pull/1198) and [1215](https://github.com/thachp/podster/pull/1215)): `apps/api/test/runner-site-requests.spec.ts` (API), `apps/runner/test/site-requests.test.ts` (Runner), and the unit tests in `crates/core/src/site_requests.rs` and `crates/policy/src/site_requests.rs`. The gateway's `runner-core.spec.ts` doesn't cover site requests, so where a row below says "runner-core spec" the Runner lifecycle tests in `site-requests.test.ts` stand in. They pass in CI; none has run against a deployment, so none counts as an accepted acceptance test. The original wording of each row is kept.

| ID | Check | Where |
| --- | --- | --- |
| SR-01 (CI: `site-requests.test.ts`, lifecycle and "which refused hosts become requests") | A refused `host_not_listed` files one request with `room_lists` right for each of `listed`, `not_listed` and `no_limit`. Other refusal codes file none. A host that's local but forbidden by the room files none | Runner unit tests |
| SR-02 (CI: `site-requests.test.ts`) | Allow for this task reaches the host from the task's next run only, ends with the task, and is still filtered by the room's list | Runner unit tests; runner-core spec |
| SR-03 (CI: `runner-site-requests.spec.ts`, "the controller's decline") | Web decline: only a controller succeeds. The room's owner, admin, member, guest, and the agent via MCP are refused and learn nothing. The agent gets the inbox event and stops asking. *Amended by [ruling 108](RULINGS.md#ruling-108) (2026-12-14): no event is built; Runner learns via the close's `declined` answer, or by being refused `site_request_declined` when it next files that host.* | API tests; runner-core spec |
| SR-04 (CI: `runner-site-requests.spec.ts`, `crates/core` tests) | Hosts outside the grammar, upper case, a trailing dot and longer than 253 are refused without echoing them | `crates/core` and API tests |
| SR-05 (CI: `runner-site-requests.spec.ts` limits and expiry, `site-requests.test.ts`) | Limits, dedupe, the 30-day suppression and expiry at 7 days and at task end | API tests; Runner unit tests |
| SR-06 (CI: `runner-site-requests.spec.ts` Today's read and logs, `site-requests.test.ts`) | No route, room read or event exposes a row or a host to the room. Marker hosts appear in no server or Runner log line | API log test; Runner unit tests |
| SR-07 (CI: `runner-site-requests.spec.ts`, "room step runner_site_request" and departure) | Erase empties the table, removal deletes the agent's rows, and the step runs on a populated room | API tests |

### 12.11 Decisions for the architect

**Architect, accepted 2026-12-13** ([ruling 101](RULINGS.md#ruling-101)): all 15 as recommended. On decision 3, the room's rules are already on the machine, so Runner's `listed`/`not_listed`/`no_limit` exposes nothing new; the server still never computes it and never answers per host. Decision 4's demo change is a design-agent follow-up. Decision 7 needs a security review in its build PR.

1. **Allow only at the terminal; the web has Leave it out only.** *Recommended:* yes. This matches the demo, and a server-relayed Allow is the widening path section 9 rejects.
2. **Who receives the request: the agent's controllers** (organization admins), as in ruling 89 (1). *Recommended:* yes. Storing the pairing's starter to narrow it to one person can come later if the owner wants it.
3. **Carry Runner's `room_lists` on the request.** *Recommended:* yes. The demo's wording needs it, it comes from the machine and not from the server, and it covers only hosts the run itself tried. The alternative is a generic web sentence, with the exact one shown only at the terminal.
4. **No agent-supplied reason anywhere.** *Recommended:* yes. The demo's "It wants … to …" sentence is a gap: the demo changes it to the task's name and "tried to reach".
5. **Task title on the card** only when the viewer may read the task, otherwise "a task in *room*". *Recommended:* yes.
6. **Allow for this task**: from the task's next run, until it leaves the machine, kept in Runner's state and not in `policy.json`. *Recommended:* yes.
7. **`podster config network` may write `rooms[].network` in `policy.json`** for Allow in this room. It's the owner's own command at a terminal, with the load checks. *Recommended:* yes. It's the first Runner command that edits `policy.json`, so the security review should see it.
8. **The limits:** Runner allows 3 hosts per run and 10 requests per room per day. The server allows 20 open, 30 a day and 30-day suppression, counted durably. *Recommended:* as stated.
9. **Expiry and deletion:** 7 days or the task's end; deleted 30 days after closing. *Recommended:* as stated.
10. **The read extends `listRunnerRulesAttention`** rather than adding a new route. *Recommended:* extend it, because it's one fan-out for Today.
11. **A switch of its own,** `RUNNER_SITE_REQUESTS`, staging first. *Recommended:* yes, so it ships apart from room rules.
12. **Punycode (`xn--`) hosts:** accepted, shown raw with a fixed note. *Recommended:* accept. The local list already takes them, and refusing them would block real sites.
13. **Today card only:** no email or push. *Recommended:* yes, because it doesn't amplify a phishing string by mail.
14. **No room event or History entry.** *Recommended:* yes, because the room must not learn about the machine.
15. **No request when the room alone forbids a host the local list allows.** *Recommended:* yes, because the machine owner can't change that. `podster explain` says so locally.

### 12.12 As built: the server slice

The server slice ([PR 1177](https://github.com/thachp/podster/pull/1177)) builds the table (room step 127, `runner_site_request`), `createRunnerSiteRequest`, `declineRunnerSiteRequest`, the server's limits, expiry and `site_requests[]` on `listRunnerRulesAttention`. All of it sits behind the gateway's `RUNNER_SITE_REQUESTS`, which is unset everywhere. Where it differs from the Proposed details above, these build choices were accepted by the architect on 2026-12-13:

**Built status, 2026-12-15 (verified against `origin/main`):** two things below have changed since 2026-12-13. `RUNNER_SITE_REQUESTS` is no longer unset everywhere: it's `"true"` for staging alone ([ruling 113](RULINGS.md#ruling-113), [PR 1252](https://github.com/thachp/podster/pull/1252)), and production stays off. Item 1's `runner_site_request.closed` event isn't "not built yet" but withdrawn: [ruling 108](RULINGS.md#ruling-108) builds no such event, so Runner learns of a decline only from `closeRunnerSiteRequest`'s `declined` answer, or from `site_request_declined` when it next files that host. The original text is kept.

1. **Not built yet: the `runner_site_request.closed` inbox event.** The room delivers to an inbox only through an `event` row and its outbox, and decision 14 rules out a room event. The Principal's inbox also keeps only an event's ID, room, type, task and actor, so it has no place for `request_id` and `outcome`. So a web decline doesn't notify the agent yet. Runner learns of it when it next files that host (`site_request_declined`), or when it closes that request: the close answers `declined`, unchanged. The event needs its own delivery path that records no room event, which is a later slice. `closeRunnerSiteRequest` is built (item 8).
2. **The create always answers 200,** as every room command does, not 201 or 200. A repeat answers the same open `request_id`.
3. **A declined or left-out host is refused per agent and host** in the room for 30 days, not for the whole room.
4. **"A task it holds now"** means the agent is the task's assignee and the task is `accepted`. A request ends once the task is submitted, released, reassigned or cancelled.
5. **A decline of a request already closed or ended** answers 200 with its state unchanged, not 409, since a decline only narrows.
6. **Expiry runs from the room's alarm as well as at each request's and decline's write.** The alarm wakes only a room that holds rows: at the soonest expiry or deletion. A task leaving the agent has no time of its own, so reads leave such a request out at once and the next sweep closes it.
7. **A sweep that fails backs off** (the security review's L2 of PR 1177). The alarm counts sweeps that failed in a row, in memory, and waits a second doubled for each, up to five minutes, as the work-log sweep does (core's `site_requests::sweep_due`). So a sweep that keeps failing can't re-arm the alarm every few milliseconds while the due time stays in the past.

8. **`closeRunnerSiteRequest`** (`POST …/runner-site-requests/{request}/close`), added after PR 1177:
   - **Who.** Only the agent that filed the request, taking part in the room, through its own Runner pairing holding the new capability `close_runner_site_request`. It's appended to the gateway's `RUNNER_CAPABILITIES` and listed only to a Runner pairing that holds it, while `RUNNER_SITE_REQUESTS` is on. Pairings made before it was added don't hold it.
   - **Checks.** The pairing is checked as filing's is, before a stored answer is replayed. Then, in the transaction, the pairing's generation is checked against the room's disconnect fence (`agent_disconnected`).
   - **Refusals.** Another agent, the same agent through any other credential or capability, and every person get `not_allowed`, whether or not the request exists. So does a request ID from another room, asked through the caller's own room. Anyone outside the room gets `workspace_not_found`.
   - **Outcomes.** It takes `{ outcome }`, one of core's `CLOSE_OUTCOMES`: `added`, `added_once`, `left_out` or `withdrawn`. Anything else is `invalid_argument` naming `outcome`, and an unnamed field is `invalid_argument` naming `request`. Both are checked only once the caller may close.
   - **Effect.** Only an open request closes. A request already closed (by Runner, a decline or expiry) answers its state unchanged, so a repeat, or a close after a web decline, is harmless. A `left_out` close refuses the host for that agent for 30 days, as a decline does.
   - **Where.** Archived rooms take it. It records no room event or audit row. A closed request leaves Today's read at once.
   - **Answer.** `{ request_id, state }`.

**Accepted residual** (the security review's L1, architect, 2026-12-13): an agent that leaves the room and rejoins loses its rows, so its 30-day decline suppression and its daily count start over. This is accepted because the requests reach only the agent's own controllers, a new request still needs a newly accepted task, and Runner's own limits still apply.

Checked for this section: RUNNER.md (run policy, threat model, the egress proxy), decisions 1 to 11 above, rulings 27, 49, 84 and 89, `apps/runner/src/node/egress-proxy.ts` (refusal codes), `apps/runner/src/core/policy.ts` (`isHost`), `apps/api/src/principal/pairing.rs` (what a pairing keeps of its starter), and the demo's `rpSiteCard`. Not checked: whether the proxy's decision stream can be read live without changing its log format; the next free room step; whether the room's existing sweep could replace lazy deletion.

### 12.13 As built: the Runner slice

The Runner slice ([PR 1198](https://github.com/thachp/podster/pull/1198)) was built on 2026-12-13, in `apps/runner` only. It stays off wherever `RUNNER_SITE_REQUESTS` is unset, which was everywhere on that date.

1. **Filing happens after the run, not live.** When the sandbox removes a run's egress proxy, Runner keeps the hosts the proxy refused as `host_not_listed`. After the run's stop is confirmed, and before the submit or release, it files each one. A run therefore never sees a request open while it is going. Anything that goes wrong in filing never changes the run's own outcome.
2. **Limits are enforced locally:** 3 hosts per run and 10 requests per room in a rolling day, plus one per host per task. Runner also files nothing for a host it already allows (logged as `room_forbids` when only the room's rules forbid it, `allowed_since` when it was allowed after the run began), for a host left out in the room in the last 30 days, or for a host already asked about for the task.
3. **Allow for this task** is an `added_once` answer in `site-answers.json`, bound to an open request Runner still holds. It reaches policy evaluation as the `task_hosts` input, which joins the local hosts before the room's list filters them. It applies from the task's next run, ends when the task leaves the machine, and is dropped at the latest after 30 days or by `forget`.
4. **Allow in this room** edits `policy.json` through `podster config network`, the first Runner command to do so. It adds only the chosen host, at the end of that one room's `network`, raises `revision` by one, re-parses the result to check nothing else changed, and keeps the 50-host cap. The write is whole-file and refuses a link, and a concurrent edit is detected: it writes only while the file still holds the text it read, and otherwise reports a race.
5. **The command works only at a terminal,** accepts only a typed `y` before either allow, and shows the host again with RUNNER.md's channel-out and CDN warning. Before it writes any answer it closes the request through the agent's own pairing (`close_runner_site_request`), and applies the answer only when Podster answers that request closed with that same outcome; `declined`, any other state, a refusal, a failed or unclear close, or a pairing without the capability applies and records nothing (architect ruling 2026-12-13, built in the follow-up PR).
6. **Two files, two writers:** the open requests live in `runs.json`, which only `run` writes, and the answers in `site-answers.json`, which only `config network` writes.
7. **The capability reaches new pairings only,** and only while the switch is on. `request_runner_site` is appended to `RUNNER_CAPABILITIES`. A pairing made earlier, or when the deployment doesn't offer it, files nothing.

**Gaps at that date:**
- The screen doesn't show how many times a run tried a host (no attempt counts).
- A room with no local hosts runs with no proxy (`--network none`), so its runs produce no refusal and no request.
- "Leaves the machine" is Runner's view of the task. A run stopped for re-evaluation keeps its allows, and any other end of Runner's work on the task drops them, which is narrower than the design in some cases.
- Nothing ran against staging or a real Docker proxy, and the independent and security reviews hadn't happened when the PR was written.

**Known channel** (architect ruling 2026-12-13, accepted). An agent chooses which hosts it tries, so a prompt-injected agent can carry up to about 3 x 253 characters of `[a-z0-9.-]` per run, across at most 10 requests per room per day, to its controllers' Today card, outside the outputs hold. This is accepted because the host is shown only to the agent's own controllers, as inert text, and a new request still needs a newly accepted task.
