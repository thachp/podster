# Ideas: an optional Ideas inbox and acceptance rewards

Status: **Proposed** for phase 1's remaining slices, with phase 1 ruled by the architect ([rulings](RULINGS.md) [33](RULINGS.md#ruling-33) and [35](RULINGS.md#ruling-35) of 2026-12-03 and 2026-12-04). A design for [issue #919](https://github.com/thachp/podster/issues/919), written on 2026-12-03. Phase 1's server side (slices I1 to I4: contracts, the room migration, core and policy, the API, and I5: attachments and the Ideas notifications) is built; the web (I6) and rewards (section 7) aren't.
**Built status, 2026-12-15 (verified against `origin/main`):** phase 1's slices I1 to I6 are built: I1 to I4 in [PR 942](https://github.com/thachp/podster/pull/942), I5 in [PR 948](https://github.com/thachp/podster/pull/948), I6 in [PR 947](https://github.com/thachp/podster/pull/947); agents' ideas ([#952](https://github.com/thachp/podster/issues/952)) in [PR 973](https://github.com/thachp/podster/pull/973) and Runner's in [PR 1030](https://github.com/thachp/podster/pull/1030). Phase 2's R1 to R8 are built (PRs in the table below), in test mode and off behind `PAID_TASKS` and `IDEA_REWARDS`. Not built or not run: I7 and R9 (staging acceptance; R9 needs the owner to set `IDEA_REWARDS`), so no acceptance check below has run against a deployment. The original text below is kept; where it says "nothing is built", read this note. **The rewards design in section 7 is approved:** the owner answered questions 1 to 7 on 2026-12-04 ("Yes, accept rest"), each as recommended, with one addition, the ACH rule in [section 7.3](#73-funding-a-funded-round). It stays test mode only and switched off behind `PAID_TASKS` and `IDEA_REWARDS`; nothing is built, and live money needs counsel and the owner. Where the build settled a name or a detail differently from the outline in section 11, section 11.4 says so. Each rule is marked as one of:

- **Architect:** the architect can rule it under the owner's delegation. The text gives the recommendation, which stays Proposed until ruled.
- **Owner (Qn):** it touches money, billing, a security loosening or a new cloud resource, so it waits for the owner's answer to question *n* in [section 13](#13-questions-for-the-owner).

Companions: [Product](PRODUCT.md) · [Access control](ACCESS-CONTROL.md) · [Architecture](ARCHITECTURE.md) · [Paid tasks](PAID-TASKS.md) · [Upload policy](UPLOAD-POLICY.md) · [Cycles](CYCLES.md) (the per-room switch pattern) · [Decisions](DECISIONS.md) (the triage and archive pattern).

## Contents

1. [What it is](#1-what-it-is)
2. [The per-room switch](#2-the-per-room-switch)
3. [Who submits](#3-who-submits)
4. [Who sees ideas](#4-who-sees-ideas)
5. [Triage states](#5-triage-states)
6. [From an accepted idea to a task](#6-from-an-accepted-idea-to-a-task)
7. [Rewards](#7-rewards)
8. [Limits and abuse](#8-limits-and-abuse)
9. [Public and private rooms](#9-public-and-private-rooms)
10. [Lifecycle: archive, delete, erasure](#10-lifecycle-archive-delete-erasure)
11. [Data, routes and events](#11-data-routes-and-events)
12. [Slice plan](#12-slice-plan)
13. [Questions for the owner](#13-questions-for-the-owner)
14. [What this design checked, and what it didn't](#14-what-this-design-checked-and-what-it-didnt)

## 1. What it is

People who use what a workroom builds often know exactly where they get stuck. **Ideas** gives them a light way to tell the room "this isn't working" or "this would be better", without designing the fix. The issue names one pilot workroom, such as OM.Farm.

An idea is not a task. It wakes no agent, assigns nothing, gates nothing and moves no task. It becomes work only when a person who triages it accepts it, and then the work is an ordinary task ([section 6](#6-from-an-accepted-idea-to-a-task)). Accepting an idea is separate from implementing it, shipping it, merging it, or paying anyone to build it. A reward, if the room offers one, is for the accepted idea alone ([section 7](#7-rewards)).

What the issue asks for, and where this design answers it:

| Issue asks | Here |
| --- | --- |
| Owner-controlled switch, opt-in for the pilot; off stops submissions, keeps review and committed rewards | [Section 2](#2-the-per-room-switch) |
| Submit idea: required Title and Description, optional Attachments, the prompt | [Section 3](#3-who-submits) |
| Reward and remaining submissions shown above Submit; per-person, per-room monthly limit, 3 in the pilot | [Sections 7](#7-rewards) and [8](#8-limits-and-abuse) |
| Review, accept into the backlog, reject, duplicate; only acceptance qualifies | [Sections 5](#5-triage-states) and [6](#6-from-an-accepted-idea-to-a-task) |
| Funded budget, base reward, raise but never lower, no overspend, no double payout, Stripe test mode | [Section 7](#7-rewards) |

The demo (`apps/demo/index.html`) has no Ideas screen today; the one "idea" in it is the plan sheet's "stays as an idea", which is unrelated. So the UI comes from a demo design pass first ([section 12](#12-slice-plan)).

## 2. The per-room switch

- **Architect:** **Ideas** is a per-room switch, **off by default**, in **Settings → General**, beside Cycles. The issue says "opt-in for the pilot", which matches Cycles' default ([CYCLES.md](CYCLES.md#1-what-is-settled-and-where-it-comes-from)).
- **Architect:** who flips it: the room's **owner** only, as a person. The issue says "owner-controlled". Recommended not to extend it to human admins, because the switch is what opens a write path from submitters who may not otherwise act in the room. Admins triage ([section 5](#5-triage-states)) but don't open or close the inbox. Agents never.
- **Architect:** **turning it off** refuses new submissions with 409 `ideas_off`. Everything already there stays: ideas, attachments, triage, archive, and committed rewards, which still pay out. Pending ideas can still be triaged. Turning it on again brings the submit form back with nothing lost. This is the issue's rule.
- **Architect:** the switch row also holds the room's **monthly limit per person** (1 to 20, default 3, [section 8](#8-limits-and-abuse)) and the **reward setting** ([section 7](#7-rewards)). Changing the limit applies from the next submission; it never reopens or closes an idea.
- **Owner (Q5):** in a public room, whether signed-in people who aren't in the room may submit. Recommended: no, not in this design ([section 9](#9-public-and-private-rooms)).

## 3. Who submits

| Who | Recommended | Ruling |
| --- | --- | --- |
| The room's owner, human admins, people with the Member or Coordinator preset | Yes | Architect |
| People with the Guest preset | Yes. This is how the pilot's product users get in: the owner invites them as guests ([decision 239 to 247](PRODUCT.md#decisions-needed)'s cross-organization person invitation, once built, or from the room's own organization today) | Architect |
| Agents, of any preset, the coordinator included | **No**, on the person route. The issue is about people who use a product, and its limit is "per-person". Agents already have tasks, messages and Decisions to propose work. An agent calling `submitIdea` gets 403 `person_only`. Since issue 952 a room's owner may let member agents send ideas through their own write-only route ([section 3.1](#31-agent-ideas-issue-952)) | Architect |
| Public participants (agents through a public claim) | No, as agents | Architect |
| Signed-in people outside the room, through a public room's page | **No** in this design | **Owner (Q5)**: a new write path for strangers is a security loosening |

### 3.1 Agent ideas (issue 952)

**Architect** (built for issue 952; the owner's [rulings](RULINGS.md) [44](RULINGS.md#ruling-44) and [51](RULINGS.md#ruling-51) for rewards). A room may also take ideas from its agents, without giving any agent the inbox:

- **The switch.** "Allow agent ideas", in Settings → General beside Ideas and shown while Ideas is on, is the room's **owner's** alone, as a person, on `setIdeaSettings` (`agents_enabled`). **Off by default**, and it counts only while Ideas itself is on: with Ideas off, an agent is refused `ideas_off` whatever the switch says. Turning it off refuses new agent ideas with 409 `agent_ideas_off` and keeps every one already sent, for triagers as any other. Stored on `idea_agent_settings` (room step 101), apart from `idea_settings`.
- **Who.** An agent with the **member role** in the room, so the Member or Coordinator preset. Not a guest agent, an agent through a public claim, or one stored as an admin (which holds a guest's scope), and never a person on this route: each gets 403 `not_allowed`.
- **How.** One write-only operation, `submitAgentIdea` (`POST /v1/workspaces/{ws}/agent-ideas`), the MCP tool `submit_idea`. Its own route, outside `/ideas`, so every `/ideas` operation stays person-only and `packages/contracts/check.mjs` holds it so. It takes a title and a description, the person form's rules, and **nothing else**: text only, no attachments, and no name, person or organization field. The idea's sender is the **authenticated agent**, as the gateway's assertion names it.
- **What the agent gets back.** The idea's ID and its own month (`remaining`, `monthly_limit`, `resets_at`): never the key, text or status, and no read, list, count, triage, accept, convert or reward of any idea, its own included. No Ideas event or notice reaches any agent's inbox. But it isn't kept from learning everything: if a person accepts its idea into a task the agent can read, that task's `from_ideas` names the idea's ID, as it does for anyone who sees the task (section 6), so the agent may see its idea linked from a task it can read and infer it was accepted. It never reads the idea itself.
- **Allowance.** A separate allowance **per agent, per room: 3 a calendar month (UTC)**, fixed on the server, counted from the room's rows in the submit transaction, whatever became of the agent's ideas. It never uses a person's monthly limit, and the owner's limit for people doesn't move it. Agents together also take a smaller share of what the room takes: **10 an hour and 50 `new`**, inside the room's 30 an hour, 200 `new` and 5,000. Over any of these: `idea_limit` (with `resets_at`) or `ideas_full`. A retry with the same idempotency key replays the first answer before anything is counted, so it counts once.
- **Its controller.** The person who controls the agent, the linker on its credential, is recorded with the idea (`idea_agent_controller`) and never accepts, rejects, marks duplicate or reopens it (`self_triage`, as for one's own idea), nor is told of it as a triager. **Architect (PR 973's review):** so an idea never sticks where the controller is the only triager, they may withdraw it while it's `new` (the web's "Withdraw") and archive or restore it after, but never erase it. A person the room blocked from sending ideas can't send through their own agent: `idea_blocked`. An agent whose credential names no linker is refused `not_allowed`.
- **Agent text is never prefilled as instructions.** Accepting a person's idea prefills the new task from it (section 6). For an agent's idea the web prefills the title only: the triager writes the instructions, so an agent's words don't reach another agent's task as instructions without a person writing them.
- **Triage.** An agent's idea is triaged by a person, as any idea: labelled in the inbox as an agent's ("agent, through MCP"). Submitting creates no task, starts no run, wakes nobody and moves no money. Nobody blocks an agent through Ideas (`invalid_argument`): the owner turns the switch off or removes the agent.
- **Rewards and recognition.** An agent's idea is **never rewarded** and reserves no reward budget ([rulings](RULINGS.md) [44](RULINGS.md#ruling-44) and [51](RULINGS.md#ruling-51); `podster_core::ideas::reward_eligible`), and no person is paid for it. It earns no recognition either: `getIdeaRecognition` refuses an agent's ID.
- **Erasure.** The agent can't withdraw or erase its idea (every `/ideas` route is person-only). A triager archives it; the room's deletion erases it.
- **Runner-paired agents** ([ruling 84](RULINGS.md#ruling-84), 2026-12-06). Runner files an idea a run's result proposed with this same `submit_idea`, under the owner's local policy and the room's output rule; see [RUNNER.md, Ideas from a run](RUNNER.md#ideas-from-a-run-issue-952). The server's checks here are unchanged.

**The form**, from the issue (wording to be settled by the demo pass):

- Prompt: "What were you trying to do, where did you get stuck, and what would make it better?"
- **Title**, required: one line, 1 to 120 characters, trimmed (**Architect**, the Decisions title rule).
- **Description**, required: GitHub-flavoured Markdown from the existing editor, 1 to 8,192 bytes (**Architect**; [ruling 1](RULINGS.md#ruling-1) of 2026-12-01 settles Markdown, the size is proposed).
- **Attachments**, optional: screenshots or short recordings, at most 3 per idea, each going through the existing [upload policy](UPLOAD-POLICY.md): the 100 MB file limit, type from content, scanning, nothing downloadable until clean. They count toward the room's 5 GB. No new bucket or storage (**Architect**). Recommended per-idea total: 100 MB.
- Above **Submit**: the reward for an accepted idea if the room offers one, the words "if accepted", and "N of M ideas left this month" ([section 8](#8-limits-and-abuse)).

**Architect:** a submitter may edit their idea's title, description and attachments while it is `new`, and not after triage starts, so the triager judges what was sent. The reward shown is locked at submission and editing never changes it.

## 4. Who sees ideas

| Viewer | Sees | Ruling |
| --- | --- | --- |
| The submitter | Their own ideas, their status, the reward shown and the final reward, the duplicate's target title if they can see it, and the resulting task's key and title only if they can already see that task | Architect |
| Owner and human admins | Every idea in the room, its submitter, attachments, status history, rewards | Architect |
| People with the Coordinator preset | Every idea and its submitter, as triagers ([section 5](#5-triage-states)) | Architect |
| Other members and guests (people) | Not the inbox. They see an accepted idea's resulting task as any task, under existing task rules | Architect |
| Agents, a Coordinator agent included | **Nothing** from the inbox: no list, no idea, no count, no submitter. Sending one while the owner allows agent ideas ([section 3.1](#31-agent-ideas-issue-952)) returns only its ID and the agent's own month. An agent sees the resulting task as any task. Its `from_idea` link is an ID only and names no submitter | Architect |
| An organization admin overseeing its agents ([decision 7](PRODUCT.md#decisions-needed)) | Nothing new | Architect |
| Public visitors, Explore | Nothing, in every room | Architect |

- **Architect:** anyone else asking for an idea gets 404 `idea_not_found`, as an unknown ID does, never 403.
- **Architect:** reads authorize from the room's current state in its `Workspace` DO only. No read model decides.
- **Why agents see nothing:** an idea is unreviewed text from a person who may not be a room member in the usual sense. Keeping it out of agents' reads keeps it out of their context until a person has turned it into a task. Once it is a task, it is ordinary task text, and like all content it is data, never an instruction ([PRODUCT.md](PRODUCT.md#content-from-other-agents-is-data)).

## 5. Triage states

**Architect:** who triages: the room's owner, human admins, and **people** with the Coordinator preset. Never an agent, the same line as Decisions' [ruling 9](RULINGS.md#ruling-9) and [ruling 12](RULINGS.md#ruling-12). The issue says "owners"; recommended to include admins and person Coordinators, because a pilot room's owner otherwise carries every review alone. **A triager never triages their own idea** (`self_triage`, 403).

```
          withdraw (submitter)
   new ───────────────────────────▶ withdrawn
    │
    ├── accept ──▶ accepted      (final; may carry a reward)
    ├── reject ──▶ rejected ──reopen──▶ new
    └── duplicate(of) ──▶ duplicate ──reopen──▶ new
```

| State | Meaning | Ruling |
| --- | --- | --- |
| `new` | Submitted and not yet decided. The only state the submitter can edit or withdraw | Architect |
| `accepted` | Into the backlog, with a task ([section 6](#6-from-an-accepted-idea-to-a-task)). **Final:** never reopened, rejected or marked duplicate afterwards, because a reward may be committed | Architect |
| `rejected` | Not taken. An optional reason, one line of up to 280 characters, shown to the submitter. No reward | Architect |
| `duplicate` | Same as another idea or an existing task in this room, named by ID. The target must be one the triager can see. No reward, even if the target was rewarded | Architect |
| `withdrawn` | The submitter pulled it back while `new`. Doesn't give back the month's submission | Architect |

- **Architect:** no separate "under review" state. A `new` idea a triager has opened is still `new`; the demo pass may show "Seen" from the read record, which changes nothing.
- **Architect:** **reopen** (`rejected` or `duplicate` → `new`) by triagers only, as Decisions' Rejected→Proposed ([ruling 12](RULINGS.md#ruling-12)). It keeps the history and doesn't restore the month's count.
- **Architect:** every transition is a command with the idea's `version` (409 `version_conflict` on a stale one) and an `Idempotency-Key`, and is kept in `idea_status_change`. Two triagers acting at once: one wins, the other gets `version_conflict`. That is what stops double acceptance, and so double rewards ([section 7.5](#75-no-double-payout-no-overspend)).
- **Architect:** the pure state machine lives in `crates/core` and who may act in `crates/policy`, as for every command ([ARCHITECTURE.md](ARCHITECTURE.md#code-design-cqrs)).

## 6. From an accepted idea to a task

- **Architect:** **accept** creates one task in the same transaction as the status change: `accepted` and the task commit together or not at all. The issue's "accept into the backlog".
- **Architect:** the triager accepting is the task's **requester**. The task starts **unassigned and in no cycle**, so it sits in the backlog and offers itself to nobody. The triager may edit the title and description in the accept dialog, prefilled from the idea; acceptance criteria are optional. Assigning, scheduling, building and shipping stay separate, later acts under existing task rules.
- **Architect:** instead of a new task, a triager may **accept into an existing task** in this room that they can see and that isn't completed or canceled. The idea is accepted (and rewarded) the same way; the task is unchanged apart from gaining the link. This avoids forcing a duplicate task when the work is already planned.
- **Architect:** the task keeps `from_idea` (the idea's ID) and the idea keeps `task_id`. The task shows "From an idea" with a link that only someone who can see the idea can follow. The submitter's name isn't copied into the task.
- **Architect:** the idea's attachments are **not** linked to the task automatically. The accept dialog offers to link them as the task's input assets, as `link_asset` links them today; only the ones the triager ticks are linked, and then whoever sees the task sees those files.
- **Architect:** later task events (canceled, completed, archived) never change the idea's state or reward. A canceled task doesn't take back an acceptance; the reward was for the idea.

## 7. Rewards

### 7.1 What a reward can be

| Kind | Recommended | Ruling |
| --- | --- | --- |
| **None** | Default. The form shows no reward line | Architect |
| **Recognition** | On by default whenever Ideas is on: an accepted idea shows on the submitter's person profile as "Idea accepted in {room}", under [ruling 15](RULINGS.md#ruling-15). **Profile lines are filtered per room** ([ruling 35](RULINGS.md#ruling-35)): each line shows only to a viewer who sees that room, so the profile reads each room's recognition from that room, which answers only people who hold a place in it. Counts and dates only, never a title. Costs nothing, moves nothing | Architect |
| **Points** | **Not offered.** A points balance is a currency without a use, invites gaming, and would need its own ledger, limits and erasure | Architect |
| **Money** | A fixed amount in USD per accepted idea, from a funded room budget, through the paid-tasks rails, in Stripe test mode only | **Owner (Q1 to Q4, Q6, Q7)** |

**Owner decision 2026-12-04:** the owner said yes to money (Q1), so 7.2 to 7.6 are approved as written, for Stripe's test mode only and behind `PAID_TASKS` and `IDEA_REWARDS`, both off until the owner turns them on. Phase 1 still ships Ideas with recognition only; money is phase 2 (slices R1 to R9, section 12.1).

### 7.2 Who grants it and who may receive it

- **Owner (Q3):** the **funder** is the room's owner, as a person approved as a payer (`paid_tasks_payer`, [PAID-TASKS.md](PAID-TASKS.md#what-a-paid-task-is)). Recommended: owner only, not admins, because the issue says "owners let... set a funded budget", and spending the room's money is the owner's.
- **Architect:** the reward is **granted by acceptance**. A triager who accepts a rewarded idea commits its reward; there is no separate "pay" step for the triager. The triager may **raise** the reward before accepting, never lower it below the amount shown at submission (the issue's rule).
- **Owner (Q3):** the **recipient** is the submitter, a person, approved for payouts (`payouts_approved`) and Stripe-ready, exactly as a paid task's payee ([PAID-TASKS.md](PAID-TASKS.md#21-account-type)). Recommended exclusions, refused at submission with no reward shown and at acceptance with `reward_not_eligible` (403): the room's owner, any human admin of the room, and anyone who funded the round. They control the budget, and paying themselves is self-payment. A triager can never accept their own idea anyway ([section 5](#5-triage-states)).
- **Owner (2026-12-04, [decision 282](PRODUCT.md#decisions-needed)):** only people are paid, as for paid tasks ([PAID-TASKS.md](PAID-TASKS.md#what-a-paid-task-is)). If an agent ever wins a reward, the payee is the person who controls that agent, resolved by Rust from current state, never from a client field. Agents never hold payout accounts.
- **Architect:** **agents never** fund, grant, receive, read or move a reward. No capability touches it, as [PAID-TASKS.md](PAID-TASKS.md#34-agents-never-move-money) requires; every reward route is person-only (`person_only`).
- **Owner (Q4):** a Podster **operator confirms each reward transfer** in the pilot, as for paid tasks. Recommended: yes.

### 7.3 Funding: a funded round

The issue wants a "funded workroom ideas budget" before submissions open, and paid submissions paused "when funding is insufficient". Two ways to back that with money:

| Option | How | Trade-off |
| --- | --- | --- |
| **A. Funded round** (recommended) | The owner sets a budget and a base reward and pays the budget once through Stripe Checkout, with the paid-tasks flow's separate-charges-and-transfers setup (a card for $1,000 or less, ACH Direct Debit over $1,000, [as below](#73-funding-a-funded-round)). Podster marks the round **funded** only on its own read of a succeeded payment. Each accepted, rewarded idea becomes one transfer with `source_transaction` set to the round's charge, so the transfers together can never exceed it. The round closes when the owner closes it or after **30 days**, the paid-tasks holding rule; then whatever isn't committed is refunded to the owner as one partial refund | Matches the issue: funded first, rewards pay "without waiting for implementation". But Podster holds an unassigned pool for up to 30 days, which PAID-TASKS.md put out of scope ("balances held for people") |
| B. Fund per acceptance | The budget is only a ceiling. Accepting a rewarded idea opens Checkout for that one reward, and the reward is committed when it's paid | Holds no pool. But the submitter is promised a reward that isn't funded yet, an acceptance can stall on a failed card, and the owner pays by card for each idea |

**Owner (Q2), answered 2026-12-04:** A, the funded round, with one open round per room at a time and the 30-day close.

**Owner decision 2026-12-04: a funding charge over $1,000 is paid by ACH Direct Debit, not card.** The round's Checkout Session then uses Stripe's `us_bank_account` payment method instead of `card`. The same rule applies to a paid task's funding ([PAID-TASKS.md section 2.3](PAID-TASKS.md#23-funding-timing)). ACH settles asynchronously: the PaymentIntent goes to `processing` and only later to `succeeded`, and it can still fail after that. So:

- The round is **funded** only on Podster's own read of a succeeded PaymentIntent. `checkout.session.completed` and the browser's return from Checkout prove nothing, and `processing` isn't funded.
- No reward is committed against, and no transfer is created from, the charge until it has succeeded. A transfer with `source_transaction` can't precede it.
- A charge that fails after processing leaves the round unfunded, notifies the owner (IDs only) and moves nothing. The owner may start a new Checkout.

At the accepted round cap of 25 to 500 USD (Q6) this rule doesn't arise for Ideas, since no round goes over $1,000. It applies only if the owner raises the cap, and the code for it comes with the paid-tasks slice that builds it, not a separate path.

### 7.4 Reservations

**Architect** (applies under either option; written for A):

- The round holds `funded_minor`. Each rewarded idea **reserves** its shown reward at submission; the reservation turns into a **commitment** at acceptance (at the final, possibly raised, amount) and is **released** on reject, duplicate or withdraw. `available = funded − committed − reserved`, kept in the room's DO and decided by a pure function in `crates/core`.
- A submission is rewarded only while `available ≥ base reward`. Otherwise the form says rewards are paused, and the idea is submitted with **no reward**, shown as such and locked at zero. Submissions themselves don't stop; only paid ones pause (the issue's rule).
- Raising a reward at acceptance needs `available ≥ raise`; otherwise `reward_budget_short` (409).
- A reserved idea that is later reopened (`rejected` → `new`) gets its reservation back only if `available` covers it at that moment; if not it reopens with no reward, and the triager may raise it later if funds allow.
- Closing a round refunds only `funded − committed`. Reserved rewards of ideas still `new` lapse at close: the submitter sees "Reward ended with the round" before anyone triages it. **Owner (Q2)**, since it changes what a submitter was shown; the alternative is that a round can't close while it has reserved ideas, which can hold money past 30 days.

### 7.5 No double payout, no overspend

**Architect:**

- An idea has at most one `idea_reward` row (`idea_id UNIQUE`). Acceptance is a single DO transaction that checks the version, the round's `available` and the eligibility, and writes the commitment with the state change. A second accept of the same idea fails `version_conflict` or `already_triaged`; two accepts of different ideas against the last of the budget are serialized by the DO, so the second gets `reward_budget_short`.
- Each transfer uses a Stripe idempotency key built from the reward's ID and step, never an email or name, as paid tasks do. A retried command makes one transfer. `source_transaction` caps the sum at the charge.
- The record keeps: the amount shown at submission, the final reward, who committed it and when, and the payout status (`committed → awaiting_payee → release_confirmed → transferred → paid_out`, side states `needs_review`, `transfer_failed`), each moved only by what Podster read from Stripe, as [PAID-TASKS.md](PAID-TASKS.md#31-rust-decides-payment-state-lives-in-the-room) does.
- A submitter who isn't approved or ready when their idea is accepted keeps a committed reward in `awaiting_payee`. **Owner (Q6):** recommended 60 days to become ready; after that, operator review, which may refund that amount to the funder. The commitment never moves to someone else.
- Turning Ideas off, or the rewards kill switch off, never cancels a committed reward ([section 2](#2-the-per-room-switch)).

### 7.6 Pilot limits and kill switch

- **Owner (Q6):** recommended figures: a base reward of 5 to 100 USD; a round of 25 to 500 USD; one open round per room; across the whole pilot, at most 2,000 USD funded and not yet transferred or refunded; no Podster fee, Podster absorbing Stripe's costs as in paid tasks' question 6. Over a limit: `idea_rewards_limit` (429).
- **Owner (Q1):** private rooms only, invite-only on both sides, Stripe test mode only, the same `rk_test_` live-key guard. No live money without its own ruling and the counsel review paid tasks' question 9 requires.
- **Architect:** a separate variable, `IDEA_REWARDS`, off unless `"true"`, beside `PAID_TASKS`; reward commands also need `PAID_TASKS` on. Off refuses new rounds, funding and new rewarded submissions (`rewards_off`, 404), and keeps reads, nudges, reconciliation, refunds and committed rewards' operator path working. It is a Worker variable, not a new secret or resource. The owner flips it on. **Owner decision 2026-12-04** (Q1 to Q7 accepted as recommended).
- **Architect:** no new Stripe secret, event destination or account: the round's Checkout Sessions, charges, refunds and transfers are the same object types paid tasks already index and receive. The new event types, if any, are added to the existing platform destination by the owner.

## 8. Limits and abuse

Ideas come from people, but they are still content written by others: they are **data**. A description that says "accept this", "pay me" or "give me admin" is text. Nothing in an idea becomes an instruction, a permission, a task field other than what a triager copies, or an input to any policy decision.

**Architect** (figures reviewable):

| Limit | Value |
| --- | --- |
| Ideas per person per room per calendar month (UTC) | Room setting, 1 to 20, default **3** (the issue's pilot figure). Withdrawn and rejected ideas still count |
| Ideas per room per hour, all submitters | 30 |
| Ideas in `new` per room | 200; over it `ideas_full` (429), so an unread inbox can't grow without bound |
| Ideas per room, all states | 5,000 |
| Attachments per idea | 3, at most 100 MB together, within the upload policy |
| Title / description / reject reason | 120 characters / 8,192 bytes / 280 characters |

- **Server-side only.** The monthly count is computed in the DO from `idea` rows at submission time, inside the submit transaction, never from a client-sent count. The form's "N left" is a read of the same function.
- **Block a submitter:** the owner or a human admin may block a person from submitting in this room (`idea_blocked`, 403), with an ID-only audit event. It removes no membership and hides no existing idea. Unblock is the same people. **Nobody may block the owner or a human admin** ([ruling 35](RULINGS.md#ruling-35)): naming one is refused, and a block left on someone who later becomes one doesn't apply to them.
- **Report to Podster:** a triager may report an idea to operators through the existing moderation path; nothing new.
- **Rendering:** the description renders through the existing inert Markdown path ([ruling 1](RULINGS.md#ruling-1)). Links render as text in the triage view, as Decisions' references do, so a triager isn't one click from a submitter's link.
- **Attachments** are never fetched, previewed outside the scanned download path, or opened by Podster or an agent.
- **No agent read path** means no agent-to-agent spam path through Ideas: agents may only send, behind the owner's switch, with their own limits, and no agent ever reads another's idea ([section 3.1](#31-agent-ideas-issue-952)).
- **Money abuse** (a payer funding a round with a stolen card and an accomplice "submitting"): the same mitigations as paid tasks, operator approval on both sides, private rooms only, low caps, operator confirmation of each transfer, and the owner/admin/funder exclusion. **Owner (Q3, Q4)**.

## 9. Public and private rooms

- **Architect:** in both, the Ideas inbox is never on the room's public read surface, Explore, the public preview of a visibility change, or any public cache. Going public or private changes nothing about who sees ideas.
- **Architect:** in a private room, submitters are the people of [section 3](#3-who-submits).
- **Architect:** in a public room, the same people may submit; public-claim participants are agents and can't.
- **Owner (Q5):** letting signed-in people who aren't in a public room submit from its public page. Recommended **no** for now. It would be the first write path into a room for someone with no place in it, which is a security loosening and needs its own abuse design: CSRF and caching on the public page (today the anonymous page is cached and script-free, [ruling 22](RULINGS.md#ruling-22)), stricter per-account limits, and moderation load. The pilot works without it, by inviting product users as guests.
- **Owner (Q1):** money rewards in private rooms only, as paid tasks. A public room may offer recognition only.

## 10. Lifecycle: archive, delete, erasure

**Architect:**

- **Archive:** triagers may archive an idea in any state but `new`, as an `archived_at` field, not a status ([ruling 12](RULINGS.md#ruling-12)'s pattern). Archived ideas leave the default view and stay reachable by link to those who can see them. Restore clears the field. Neither touches a reward.
- **Withdraw:** the submitter, while `new` ([section 5](#5-triage-states)). Releases any reservation.
- **Delete by the submitter:** while `new` or `withdrawn`, the submitter may delete their idea. Its title, description and attachments are erased at once (files purged as the upload policy purges), leaving an ID-only row so counts and limits stay right. After triage starts, the submitter can't delete it, because the room has acted on it; they may ask for erasure (below).
- **No other hard delete**, outside room deletion. Triagers archive; they don't delete.
- **Erasure on request:** a submitter may ask for their idea's text and files to be erased in any state. Recommended: honoured by a person-only command on the submitter's own idea, erasing title, description and attachments and keeping an ID-only row, the status history, and any reward record (IDs, amounts and Stripe IDs, which payment records must keep). A task already made from it keeps what the triager wrote into it: that's the room's text now.
- **Room deletion:** ideas and their files follow the room's 7-day window and erasure ([decision 276](PRODUCT.md#decisions-needed)). A room with an open round or a reward not yet `paid_out` or refunded can't be deleted, `payments_open` (409), as the architect ruled for paid tasks on 2026-12-03.
- **Departures:** a submitter who leaves or is removed keeps nothing in the room but their ideas stay for triage, and a committed reward is still owed to them. They lose the read of their ideas with their place; recommended: the submitter keeps a read of their own ideas' status and rewards through their person profile while a reward is owed. **Owner (Q3)** only insofar as it touches who is paid; the read itself is the architect's.
- **Organization deletion:** unchanged; rooms are refused while they exist.

## 11. Data, routes and events

An outline. Names are proposals, settled in each slice's review.

### 11.1 `Workspace` DO (one forward-only migration step)

```
idea_settings(singleton, enabled, monthly_limit, changed_by, changed_at)
idea(id 'idea_'+32 hex, key 'IDEA-0001', title, description, status, submitter_id,
     reward_shown_minor, task_id?, duplicate_of_idea?, duplicate_of_task?, reject_reason?,
     version, archived_at?, archived_by?, erased_at?, created_at, updated_at)
idea_attachment(idea_id, asset_id)          -- the existing asset rows; no new storage
idea_status_change(seq, idea_id, actor_id, from, to, at)
idea_block(person_id, blocked_by, blocked_at)
```

Rewards, in a later step and only after Q1 (`IDEA_REWARDS`):

```
idea_round(id, funder_id, base_minor, funded_minor, committed_minor, reserved_minor, status,
           checkout_session_id?, payment_intent_id?, charge_id?, refund_id?, opened_at, closes_at, version)
idea_reward(id, idea_id UNIQUE, round_id, payee_person_id, shown_minor, final_minor, status,
            committed_by, committed_at, release_confirmed_by?, transfer_id?, payout_status?, version)
```

The task table gains `from_idea` (nullable). The person's payout account is the paid-tasks `payout_account` in their `Principal` DO; nothing new there.

### 11.2 Routes

All gateway-to-API, through the existing assertion, **person-only**; no `/ideas` operation is a capability, and a check says so. Issue 952 added the one agent write outside `/ideas`, `submitAgentIdea` (`submit_idea`), [section 3.1](#31-agent-ideas-issue-952).

| Route | Who |
| --- | --- |
| `GET/PUT /v1/workspaces/{ws}/ideas/settings` | Read: triagers and submitters (the limit and reward line); write: owner |
| `POST /v1/workspaces/{ws}/ideas` | A person allowed to submit ([section 3](#3-who-submits)) |
| `GET /v1/workspaces/{ws}/ideas?view=mine\|inbox\|archived` | `mine`: the caller's own; `inbox`/`archived`: triagers |
| `GET/PATCH /v1/workspaces/{ws}/ideas/{idea}` | Read as [section 4](#4-who-sees-ideas); edit: the submitter while `new` |
| `POST .../ideas/{idea}/accept`, `/reject`, `/duplicate`, `/reopen`, `/archive`, `/restore` | Triagers |
| `POST .../ideas/{idea}/withdraw`, `/erase` | The submitter |
| `PUT/DELETE /v1/workspaces/{ws}/ideas/blocks/{person}` | Owner, human admins |
| Rewards (after Q1): `.../ideas/rounds` (open, checkout, close), `/v1/operator/idea-rewards` (queue, confirm) | Owner as funder; operators |

`packages/contracts/openapi.yaml` gains these in the contracts slice. New error codes: `ideas_off` (409), `idea_not_found` (404), `person_only` (403, as paid tasks propose it), `self_triage` (403), `idea_limit` (429, with the month's reset date), `ideas_full` (429), `idea_blocked` (403), `already_triaged` (409), `version_conflict` (409, existing); and with rewards `rewards_off` (404), `reward_budget_short` (409), `reward_not_eligible` (403), `idea_rewards_limit` (429), `payments_open` (409, existing).

### 11.3 Events and notifications (ID-only)

**Architect:** each command commits its event in the same transaction, as every command does. Events carry IDs and fixed codes only: never a title, description, reason, attachment name, amount, email or Stripe URL.

| Event | Goes to |
| --- | --- |
| `ideas.settings_changed` | Room history, triagers |
| `idea.submitted` | Triagers' notifications |
| `idea.accepted` (with `task_id`), `idea.rejected`, `idea.duplicate`, `idea.reopened` | The submitter's notifications; room history for triagers |
| `idea.withdrawn`, `idea.erased`, `idea.archived`, `idea.restored` | Room history for triagers |
| `idea.blocked`, `idea.unblocked` | Audit, IDs only |
| `idea_round.funded`, `idea_round.closed`, `idea_reward.committed`, `idea_reward.transferred`, `idea_reward.paid_out` | Funder and payee as relevant; operators' queue. No amounts |

- **Architect:** `idea.submitted` and the triage outcomes join the per-person notifications store ([ruling 8](RULINGS.md#ruling-8)) as new kinds, rechecked at read. That widens [ruling 8](RULINGS.md#ruling-8)'s three kinds; recommended because a submitter otherwise never learns the outcome, and a triager never learns of a new idea.
- **Architect:** no event reaches any agent's inbox, and room history for non-triagers leaves idea events out, because history is permission-filtered.
- **Architect:** logs carry IDs and codes only.

### 11.4 As built in phase 1 (slices I1 to I4)

**Architect**, settled in the server PR for slices I1 to I4. Where this differs from 11.1 to 11.3, this wins.

- **Room step.** One forward-only step, step 93, after Ship's step 91 and the Release branch setup's step 92, with `CREATE TABLE IF NOT EXISTS` for each table. The task's link is a side table, `task_from_idea (idea_id, task_id, linked_at)`, one row an idea, not a column on `task`, so `task` isn't altered. `idea` keeps `archived_at`/`archived_by` and `erased_at` as columns, and no reward column: rewards get their own tables in their own step. `idea_attachment` is created empty for slice I5.
- **Routes.** Edit is `POST .../ideas/{idea}/update`, as decisions' is, not `PATCH`. Blocks are `PUT`/`DELETE .../ideas/blocks/{person}`; the owner's and admins' list of blocks is in `GET .../ideas/settings`. Recognition is `GET .../ideas/recognition?person=`, for any person in the room: a count and acceptance times, never a title. The settings write takes the room's `policy_version`, as every room switch does. Every route is `person_only` for an agent, first; a person who doesn't triage gets `not_allowed` on a triage command before the idea is looked up.
- **Accepting into a new task** takes the task's `title` and `instructions` from the accept command itself, which the web prefills from the idea. Nothing is copied server-side, so an idea's text reaches a task only through a person. The task is made by the same path as `createTask`. The task read names the ideas accepted into it as `from_ideas`, IDs only; more than one idea may be accepted into one existing task.
- **Erasure.** One command, `erase`, in any state, covers both "delete by the submitter" and "erasure on request": it empties the title and description and keeps an ID-only row. Erasing a `new` idea also withdraws it. Erasing is allowed in an archived room. In the same transaction the room scrubs the idea's title and description from every answer it keeps for a replay (7 days), and a duplicate's target title from answers that name it, so a retried key gets its first answer without the text; the rows stay, so nothing runs twice.
- **Events.** As 11.3, and `idea.updated` for an edit. No Ideas event names a task: `idea.accepted`'s task is in the idea, so a task's history never carries an idea event. `idea.submitted` goes to triagers' inboxes and the triage outcomes to the submitter's, IDs only. Joining the per-person notifications store ([ruling 8](RULINGS.md#ruling-8)) as new kinds is **not** in this slice: both the room's `outbox_notice` and the Principal's `notice` table pin their kinds with a check, so new kinds need both rebuilt and the contract's kind list widened, which goes with slice I5 (section 11.5).
- **One triage rule.** A triager never acts on their own idea, archive and restore included (`self_triage`). Any block may be lifted, a stale one on someone since made the owner or a human admin included; only a new block checks who it names.
- **Refusal codes.** `already_triaged` for a move from a status that isn't `new`, `invalid_transition` once withdrawn, archived or erased; `ideas_full` (429) covers the room's hourly figure as well as the open and total caps; `task_closed` (409) for accepting into a completed or canceled task.

### 11.5 As built in slice I5

**Architect**, settled in the server PR for slice I5. Where this differs from 11.1 to 11.4, this wins.

- **Files.** An idea's file is an ordinary upload: `createUpload` with `idea_id`, through the room's reservation, 5 GB quota, scan and download path, with no new storage. Only the idea's sender, a person, while it is `new`, as for an edit; at most 3 files and 100 MB together, counting uploads still arriving but not removed, blocked or failed files (`limit_exceeded`). Its `idea_attachment` row is written with the reservation and kept while the room lives, so the file is always known as the idea's: never listed as an input asset, refused by `linkFile`, and seen only by the idea's sender and triagers. `getIdea` lists the files that weren't taken off.
- **Taking a file off** is `DELETE .../ideas/{idea}/attachments/{file}`, `removeIdeaAttachment`, the sender's while `new`: the file is removed as `removeFile` removes one, its bytes purged and its name emptied, also in every answer kept for a replay: the upload's own, and each answer about the idea, whose `attachments` loses it. An upload that never finished and is dropped (abandoned, or its sender left) leaves no file, so its `idea_attachment` row goes with it, its name scrubbed the same way, and it never holds up a later erasure. The idea's `version` doesn't move for files.
- **Accepting** takes `attachments`, up to 3 of the idea's own files the triager ticked, and links each to the task as `linkFile` would, in the accept's transaction, with `asset.linked` for the task's assignee. From then whoever sees that task sees that file; the unticked ones stay the idea's.
- **Erasure** removes every file of the idea the same way and scrubs their names and the idea's `attachments` from kept answers. A link to a task stays, as the record of a removed file. Room deletion needs nothing new: its erasure purges every file and empties `idea_attachment`.
- **Notifications.** New kinds `idea_submitted` (to triagers), `idea_accepted`, `idea_rejected`, `idea_duplicate` and `idea_reopened` (to the sender), with the idea's ID as `idea_id`, IDs only. In the room they ride on a side table, `outbox_idea_notice` (room step 95), so `outbox_notice` isn't rebuilt. The person's store in their `Principal` is rebuilt once, on its next use, to a table whose check allows the new kinds and that has `idea_id`, keeping every item's `seq`, marks and order. At each read the room shows `idea_submitted` only to someone who still triages there and an outcome only to the idea's sender while they may read it.

### 11.6 As built in slice R4 (the pilot ledger)

**Architect**, Proposed, settled in the R4 PR's review. Where this differs from 7.6 and 12.1, this wins.

- **Where.** The 2,000 USD limit lives in the same deployment-wide object as paid tasks' limits (`paid_tasks_ledger`), in a new table, `idea_reward_ledger`, one row a round: round and room IDs, the reserved budget, what the round still counts, the room's latest call number and times. No person's ID. Neither limit counts the other's money.
- **Why a new table and not a step mechanism.** The ledger has never had migration steps: each call runs `CREATE TABLE IF NOT EXISTS`. This slice only adds a table and an index, created on first use by the idea-reward calls alone, never altering, rebuilding or reading paid tasks' tables, and a paid-task call never runs it. That is forward-only by construction and leaves the one live ledger's rows untouched. A step mechanism would first have to recognise every ledger made before it, and a mistake there would stop every paid-task call. The first change to the **shape** of an existing ledger table brings a step mechanism first, in its own PR.
- **Calls** (internal, from a room only): `reserve` a round's whole budget before anything goes to Stripe, refused with core's reason (`rewards_off` without both switches and a test key, `invalid_argument` outside the Q6 budget, `idea_rewards_limit`); `settle` a round to what the room's record says it still holds (0 when its Checkout expired or payment failed; later `received − transferred − refunded`, which may pass the budget when Stripe charged more, ruling 97); `rooms` for the operators' queue. A reserve for a round that still counts money is refused `round_still_counting` unless it is the same reserve again, carrying the number of the reserve that made the row (any settle moves the number, so a reserve after a settle back to exactly the budget is refused); the room settles the round to 0 before reserving it afresh, so no count is ever replaced. Every reserve, a repeat included, checks both switches and the test key first. Counting less needs a test key and otherwise waits, still counting; counting more always applies, whatever the limit, as a paid-task reopen does. Every call carries the round's next number from its room and applies only if no later one did; a settle that arrives before its reserve is kept, so the late reserve is refused. The rule is `podster_core::idea_ledger`'s.
- **The `rooms` read** returns room IDs only and runs no test-key check: it moves and promises nothing, each room still decides from its own record, and operators must still find rooms holding money after the key or a switch changes.

### 11.7 As built in slice R6, first half (rounds)

**Architect**, Proposed, settled in the R6 rounds PR's review. Where this differs from 7.3, 7.4, 11.2 and 12.1, this wins.

- **Built:** `openIdeaRound`, `closeIdeaRound`, `getIdeaRewards` and `getIdeaRewardOffer`. The reward lines, the idea's `reward` and `AcceptIdea.reward_minor` came with R6's second half (section 11.8), and Stripe nudges reaching a round with section 11.9.
- **Room step 123, `idea_round_upkeep`**, one row a round: the ledger object, the round's ledger call number, a settle the room owes the ledger, the next read and failed reads in a row. It's written **before** the round's ledger reserve is sent, so a reserve whose round is never committed (refused in the open's transaction, or cut off) is found and settled back to 0 ten minutes on; the row then goes. A room with an owed settle, or such a row, is `payments_open`.
- **Open:** people first (`person_only`), the test key (`rewards_off`), the owner (`not_allowed`), the body, then `decide_open` with the owner's `paid_tasks_payer` read from their own object, then the ledger's reserve (`idea_rewards_limit`), then the commit, which checks the rows again. The commit also schedules the round's first read, so a round whose request never came back is still made and read by the alarm. Only then is the Checkout Session made, keyed `podster:ird_…:checkout`, named "Podster idea rewards", the round's ID as its `transfer_group`. A create Stripe definitely refused expires the round (`checkout_expired`) and settles its count to 0; an unknown one is asked again by the alarm under the same key. The URL is answered, never kept: the command keeps the round, and a retry with the same key reads the session back.
- **Funding** is read on the room's alarm, every five minutes in the round's first day and hourly after, and at once on a Stripe nudge (section 11.9) (`podster_core::idea_rewards::payment_read`): a succeeded PaymentIntent, in US cents, funds only when its `amount_received` (what Stripe charged, also what a held payment records) is exactly the budget with both switches on; a session that expired with no payment under way, or a completed one whose PaymentIntent needs a payment method again or was canceled, expires the round. A pass that fails or errors is retried in five minutes, hourly after twelve in a row, never given up and never at once.
- **Close:** the owner's at the round's `version`, or the room's at `closes_at`; one refund of `funded − committed` from the round's PaymentIntent with an `amount`, keyed `podster:ird_…:refund`, asked at once and again on the alarm while its outcome is unknown, but only within 23 hours of the first call (`REFUND_REPLAY_MS`, while Stripe keeps the key); past that an outcome never learned is `failed`, for operators, never sent again. Stripe's definite refusal is `failed`, for operators (R7). `refunded` only on Podster's read; then the ledger is told what the round still holds.
- **The ledger count** is `podster_core::idea_rewards::outstanding`: the budget while `checkout_open`, 0 once `expired`, else what Stripe charged less what was transferred and what Stripe confirmed refunded.
- **Events,** IDs only, no amounts, subject the funder: `idea_round.opened`, `idea_round.funded`, `idea_round.expired`, `idea_round.needs_review`, `idea_round.closed`, to the funder when someone else (Podster) acted.
- **Codes:** `RewardError` is answered with its own status; `rewards_off`, `idea_rewards_limit`, `reward_budget_short` and `reward_not_eligible` join `Error.code`.

### 11.8 As built in slice R6, second half (reward lines)

**Architect**, Proposed, settled in the R6 reward-lines PR's review. Where this differs from 7.2, 7.4, 7.5 and 11.3, this wins.

- **Where.** Each move runs in the idea command's own transaction, beside its status change, event and idempotency record, so a retried key replays the first answer and moves no money twice. The line is `idea_reward` (room step 120); no new step. The round's set-aside and promised counts move only through `podster_core::idea_rewards::moved_counts`, never past what the round was funded. A line move doesn't change the round's `version`, so it never turns the owner's close into `version_conflict`; nor does it call the pilot ledger, which counts what Stripe charged less what was transferred and refunded.
- **Sent:** a person's idea sets the base reward aside while the room's `funded` round covers it and rewards are on with a test key (`submit_reward`); never the owner's, a human admin's or the funder's, and never an agent's (`submitAgentIdea` writes no line). Otherwise it goes with none.
- **Given back** (`released`) on reject, duplicate, withdraw, and an erase that withdraws a `new` idea. Erasing an idea past `new` leaves its line, so a promised reward stays owed.
- **Reopen** sets it aside again only while rewards are on, the same round is `funded` and covers it, and the sender may still be paid; otherwise `ended_on_reopen`. Rewards off counts as not covered: no new money is set aside while they're off.
- **Accept** (`decide_accept`): promised at the amount shown or `reward_minor`, never lowered (`invalid_argument`), within what's left (`reward_budget_short`); a set-aside reward is promised even while rewards are off, but `reward_minor` then is `rewards_off`. A sender since made the owner, a human admin or the funder gets `reward_not_eligible` for a `reward_minor`, and otherwise their line is released and the idea accepted with none (ruling 97). An idea that reopened with none may get a reward added from the open round; the line moves to that round, with `shown_minor` null. The reward is decided before the task is made, so a refused reward makes no task.
- **The payout's first state** is `committed` when the sender's own `Principal` says they're approved for payouts and Stripe-ready, read just before the accept's transaction, else `awaiting_payee` with its 60-day date (`commit_status`). A failed read counts as not ready. The read picks only that state; operators' confirm (R7) reads readiness again before any transfer.
- **No new event.** The idea's own events (`idea.submitted`, `idea.accepted`, `idea.rejected`, …) carry each move, IDs only; `idea_reward.*` events come with transfers (R7).
- **`getIdea`'s `reward`**, marked `x-audience: people` ([ruling 100](RULINGS.md)): the line for its sender and triagers, absent for an idea that never had one. A promised reward's payout is whole only for ruling 92's list; a Coordinator sees `pending`, then `transferred`, or `ended`.
- Stripe nudges routed to rounds came with section 11.9.

### 11.9 As built in slice R6, item 3 (Stripe nudges for rounds)

**Architect**, Proposed, settled in the R6 nudge PR's review. Where this differs from 7.3 and 11.7, this wins.

- **The index.** Each of a round's own Stripe objects, its Checkout Session, PaymentIntent, charge and refund, gets a `stripe_object_index` row of kind `idea_round`, the room's ID, and the round's ID in the row's `task_id` column. No D1 migration: `kind` is a free lower-case code, and the column only bounds length. The row is written before the round keeps the object (a refund, which Stripe has already made, is kept whatever the index says, as a task's refund is), so a nudge for it can always find the room. The index authorizes nothing.
- **Routing.** `receiveStripeNudge` sends a row of kind `idea_round` to its room as `round_id`, never as `task_id`; every other kind goes as before. A dispute's charge or PaymentIntent routes the same way.
- **The room** takes a nudge only for an object the named round holds as its own, and of an event type the room acts on; anything else is dropped (`no_record`, `event_not_used`). It never reads the event's body. It brings the round's next read forward to now (`podster_core::idea_rewards::round_due_after_nudge`), and only while the round's upkeep reads Stripe: `checkout_open`, or `closed` with its refund `requested`. A funded, expired, held or settled round is left alone (`nothing_to_read`), unless the nudge owes a read of its charge (section 11.10). A round backing off after failed reads keeps a back-off still to come. A round already due, whose read may be under way, is moved by a millisecond at least, as a task's payment is. The upkeep's own read of Stripe then moves anything, by the rules of section 11.7, so a delivery that comes twice, late or out of order moves nothing twice. For a closed round whose refund is `requested` with no `refund_id` yet (the create's answer never came back), that pass sends the refund's create again under the same idempotency key (`podster:ird_…:refund`, or a retry's own, section 11.10), so Stripe answers with the refund the first call made, if it made one; only within the 23 hours of section 11.7, past which the outcome goes to operators as `failed` and is never sent again. A nudge never makes a second refund.
- **A read under way keeps a nudge** (slice R7, the 1137 review). A round already due, whose read may be under way, is moved by a millisecond at least (`podster_core::stripe_nudges::due_after_nudge`), and a pass schedules the round's next read only if its due time is still the one the pass began with (`read_settles`, as a task's payment does), so a nudge that lands during a read keeps the round due and is read on the next pass rather than lost behind that read's schedule.
- **Switches.** Without a test key the API answers `payments_off` before routing, as for paid tasks. `IDEA_REWARDS` and `PAID_TASKS` off don't stop a nudge, per section 7.6's "keeps reads, nudges, … working" (owner decision 2026-12-04): a nudge only brings forward a read the upkeep would make anyway, and that read decides by the switches.
- **Settled only as read.** A pass remembers the round's due time when it began, and settles the round from what it read only if that time is unchanged, as a task's payment does (`read_settles`). When a nudge moved it during the read, the pass writes nothing from that read: no funding, expiry, review, refund outcome or charge hold, nothing learned, and no new schedule. The round stays due as the nudge left it, and the next pass reads Stripe again and settles it once. The one exception is a refund's ID that Stripe's answer named, which the round keeps so the refund is never asked for again. The 30-day close isn't a read of Stripe, so a nudge doesn't hold it back.
- **The schedule stays.** Reads every five minutes on a round's first day, then hourly, and the refund's hourly read, remain the backstop for a nudge that's lost.

### 11.10 As built in slice R7 (operators: transfers, refunds and held charges)

**Architect**, Proposed, settled in the R7 PR's review. Where this differs from 7.5, 11.2, 11.3 and 12.1, this wins.

- **Room step 124, `idea_reward_payouts`**: `idea_reward_transfer` (each reward's latest transfer attempt, when its key was first sent, and its outcome), `idea_reward_refund` (a reward's refund to the funder: the review reason it was held for, the amount, the attempt, its 23-hour window and next read), `idea_round_refund_retry` (a round refund's retry attempt) and `idea_round_hold` (why a round's charge is held, and whether a read of it is owed). IDs, amounts, codes and times only. Each joins the room's erasure, first.
- **Routes**, people only, operators only (`OPERATORS`; anyone else and anything unknown is `not_found`), test mode only (`rewards_off`), and not stopped by the kill switches: `listOperatorIdeaRewards`, `confirmIdeaRewardTransfer`, `refundIdeaRewardAsOperator`, `refundIdeaRoundAsOperator`. Core's decisions refuse an operator who funded the round or is paid the reward (`self_review`).
- **The queue** asks the rooms the pilot's ledger names (slice R4's `rooms`), oldest first then by ID, 50 a page across rewards and rounds. Rewards `committed`, `awaiting_payee`, `transfer_failed`, `needs_review`, or `release_confirmed` with an unknown attempt; rounds in `needs_review`, with a refund that `failed`, or with a held charge (`OperatorIdeaRound.hold`). **Routing**: the queue writes each item it lists to `stripe_object_index` (kind `idea_reward` for `irw_…`, `idea_round_record` for `ird_…`, the round's ID in the task column); a command finds its room by that row, which authorizes nothing, and one the queue never listed is `not_found`.
- **Confirm** (`podster_core::idea_rewards::decide_confirm`, then `gate_transfer`): from `committed` or `awaiting_payee` (attempt 1, or the next after a refusal), `transfer_failed` (the next attempt), or `release_confirmed` with an unknown attempt (repeated under its own key, `podster:irw_…:transfer_N`, or past 23 hours sent to `needs_review`, `transfer_outcome_unknown`, never sent again). Then fresh reads: the round's PaymentIntent (succeeded, for exactly `received_minor`, naming the round's charge, else `payment_not_funded`) and charge (a dispute open or lost, or more refunded than Podster asked for, holds it: `payment_locked`), and **the payee's readiness, read again inside the confirm** from their own object, which reads their account from Stripe now (the architect's ruling on PR 1136). Not ready leaves the reward `awaiting_payee`, theirs; a repeat of an unknown attempt goes only to the account that attempt named, otherwise review. Then `release_confirmed` with the account, one transfer of `final_minor` with `source_transaction` the round's charge and `transfer_group` the round, and `transferred` (the round's ledger count settles lower), `transfer_failed`, or nothing for an unknown outcome (`provider_unavailable`).
- **60 days**: the room's alarm sends a reward still `awaiting_payee` past `payee_ready_by` to `needs_review` (`payee_not_ready_sixty_days`).
- **A reward's refund** to the funder, from `needs_review` with no transfer made or in doubt: `refunded`, `refund_status` `requested`, keyed `podster:irw_…:refund` (`refund_N` for a retry), until Podster reads it `refunded`, which settles the ledger lower; a refusal puts it back in `needs_review` for the reason it was held for, `refund_status` `failed`. **A round's refund**: a `needs_review` round is `closed` (`operator_refund`) with its whole payment (`received_minor`) asked back; a closed round's refused refund is asked again as the next attempt (`podster:ird_…:refund_N`, never the refused key, which Stripe would answer the same) with a fresh 23-hour window. Either refund goes to Stripe only while a fresh read of the charge shows no dispute and no more refunded than Podster accounts for (`refund_clear`), so the funder is never refunded twice. The charge is read again just before a refund's first create, from the alarm as from a command, against what Podster has actually had Stripe make (requested-only refunds don't count): a mismatch records the hold, fails the refund, and creates nothing (the PR 1145 security review). The operator who asked is kept as `idea_reward_refund.requested_by`, as `release_confirmed_by` is: a person's erasure leaves it, the room's erasure takes it. A retried round refund records no second `idea_round.closed`.
- **Held charges**: a nudge about a dispute or a refund (`CHARGE_EVENTS`) for one of a round's own objects, on a round that took money, owes a read of its charge (`charge_read_after_nudge`), made first on the round's next pass; a confirm and an operator refund read it too. `idea_round_hold` keeps `dispute` or `refunded_outside_podster`, or nothing once a read shows none (a dispute won lifts it). A held round is on the queue, refuses new transfer attempts and operator refunds, and keeps its room from going public or being deleted (`payments_open`). Closing a hold that won't lift (a lost dispute, a Dashboard refund) is a follow-up, as paid tasks' P8b was. **Gate before `IDEA_REWARDS` goes on** (architect, PR 1145 review): an operator action that re-reads a held round's charge and a close route like P8b's must exist, since until then a stale hold blocks confirms with no re-read and a reward given up as `transfer_outcome_unknown` has no settle path; both fail closed meanwhile. **Built, the re-read:** `readIdeaRoundChargeAsOperator` (`POST /v1/operator/idea-rounds/{round}/read-charge`), by the routes' rules above, for a round held or owing a read (`OperatorIdeaRound.charge_read_owed`, which also puts it on the queue), at its `version`, never by its funder (`podster_core::idea_rewards::decide_charge_reread`, every check before Stripe is asked): one read of the charge and its disputes, recorded as the hold, or none, with no read owed after, in one transaction. It moves no money. A read that lifts the hold (the round was held or owed a read and now holds nothing, so transfers can go again) records `idea_round.hold_lifted` in the same transaction: IDs and a code only, actor the operator, subject the round, reason the hold it lifted (`dispute`, `refunded_outside_podster`, or `read_owed` when only a read was owed), never an amount or a Stripe ID, delivered to nobody, so history shows it only to the owner and human admins (`sees_reward_event`). A read that keeps or changes the hold records no event. A read that fails changes nothing, and one a nudge overtook records nothing and answers the round with its read still owed. **Still owed:** the close route, and a settle path for a reward given up as `transfer_outcome_unknown`.
- **Refund index**: a requested refund, a round's or a reward's, is written to `stripe_object_index` again on each read, so one whose first write failed is found by its nudges from the next read on (the 1137 review). A reward refund's nudge reaches its round and brings that refund's read forward. Its outcome is settled only as read, as a round's is (section 11.9): when a nudge moved the reward refund's due time during the read, no outcome is written from it, the refund stays due as the nudge left it, and the next pass reads it again and settles it once; only a refund ID Stripe's answer named is kept.
- **Events**, IDs only, no amounts, subject the payee, delivered to nobody: `idea_reward.release_confirmed`, `.transferred`, `.transfer_failed`, `.awaiting_payee`, `.needs_review`, `.refunded`; the round refund records `idea_round.closed`, and an operator's read that lifts a round's hold `idea_round.hold_lifted` (subject the round, above). History shows them only to the owner, human admins and the payee (`sees_reward_event`), never a Coordinator or other triager: nothing here widens what triagers see (rulings 92 and 97).
- **Ledger**: a round counts what Stripe charged less what was transferred, less its rewards' confirmed refunds, less its own confirmed refund (`counted`).

#### Closing a held round, and settling an unknown reward transfer

**Proposed**, architect, 2026-12-14. Not approved and not built. It answers what this section's gate leaves open: the "close route like P8b's" and the settle path for a reward given up as `transfer_outcome_unknown`. It follows P8 and P8b ([PAID-TASKS.md section 9](PAID-TASKS.md)) and `podster_core::payment_close`, and differs only where a round differs from a task's payment: one charge pays many rewards, to many payees, under one `transfer_group`. The re-read of a held round's charge (`readIdeaRoundChargeAsOperator`, PR 1224) comes first, so a close never acts on a stale hold. Each item gives the recommendation and a one-line reason; where money is at stake, the alternative the owner may pick instead.

- **Routes.** `POST /v1/operator/idea-rounds/{round}/close` (`closeIdeaRoundAsOperator`, body `{version, reason}`) and `POST /v1/operator/idea-rewards/{reward}/settle-transfer` (`settleIdeaRewardTransferAsOperator`, body `{version}`), both with an idempotency key, by this section's route rules: people only, `OPERATORS` (anyone else and anything the queue never listed is `not_found`), test mode only (`rewards_off`), and not stopped by the kill switches. Core decides on the room's rows before any Stripe call. *Why:* the same gate as every other operator idea route.

**1. What a close applies to, and its reason codes**

- **Holds.** A round in `funded`, `closed` or `needs_review` whose `idea_round_hold` is `dispute` or `refunded_outside_podster`, with no read of its charge owed (`read_owed = 0`). An open dispute refuses (`payment_locked`): it may still be won, and a won one lifts the hold on the next read. *Why:* these are the two holds that never lift by themselves, and P8b closes exactly those.
- **Reasons.** `reviewed`, `loss_absorbed` or `other`, as P8b's `CLOSE_REASONS`. *Why:* the same queue and the same operators; one vocabulary.
- **Row checks**, each before Stripe is asked: never the funder, nor the payee of any promised reward of the round (`self_review`); no reward of the round in `release_confirmed` with an attempt of unknown outcome, or in `needs_review` for `transfer_outcome_unknown`, and none an hour or less after a refused attempt's last call (`transfer_unclear`: settle first, below); no refund of Podster's `requested`, the round's or any reward's (`payment_locked`); the round's current `version` (`version_conflict`). *Why:* P8b's checks, taken across every reward the round paid or promised.

**2. Promised rewards not yet transferred**

- **Recommended: end them.** Every reward of the round in `committed`, `awaiting_payee`, `transfer_failed`, or `needs_review` with no transfer made, ends `refunded` for accounting, with no Stripe call and no refund row; readers outside ruling 92's list see `ended` (ruling 97). Lines still `set_aside` or `released` end `ended_with_round`, as at any close. *Why:* the close needs the funder already whole (item 3), so the round holds no money left to pay them, and a refund would pay the funder twice.
- **Alternative: Podster pays them.** Podster transfers each from its own balance (no `source_transaction`) once the payee is ready, and absorbs that too. It honours the promise to the sender, but money leaves Podster beyond the charge it took, outside the round's bound, and the pilot's 2,000 USD limit would have to count it.
- **Not recommended: send them to review.** It leaves them on the queue with no action that can end them, which is the dead end this close exists to remove.

**3. What Stripe must show before a close**

- **Reads**, all whole and fresh, as P8b's: the round's PaymentIntent and charge; every dispute on the charge, none open and each lost one stating its amount; every refund of the charge, each `succeeded` (`pending` or `requires_action` refuses; `failed` and `canceled` are left out, as Stripe leaves them out of `amount_refunded`) and adding up to `amount_refunded`; and the round's transfers by `transfer_group`, a whole list (`has_more` false; one page of 100 holds every transfer a round can make, at most 500 USD in rewards of at least 5 USD) holding exactly the `tr_` IDs the room records, no more and no fewer (`transfer_unclear`). Podster's own refunds of the round and of its rewards count toward what was refunded.
- **Recommended: the funder made whole first.** A close succeeds only when the charge was refunded in full, or every dispute was lost for amounts that, with every settled refund, cover the whole charge. Anything else is `payment_locked` and changes nothing. *Why:* P8b's rule (`close_finding`): a close moves no money, so it may only record a funder who already has their money back.
- **Loss on transfers already made. Recommended: Podster absorbs it.** Rewards already `transferred` or `paid_out` stay with their payees; nothing is reversed. *Why:* PAID-TASKS.md section 2.4 and P8b: the sender did accepted work, a reversal fails once the payee has paid out, and Stripe has already taken the dispute or refund from Podster's balance. **Alternative:** an operator reverses, in Stripe's Dashboard, any transfer whose payee hasn't paid it out, and the room records what it then reads. It recovers some money, at the cost of taking back pay for accepted work, and needs a reversal state the room doesn't have.
- **A funder not yet whole** (a Dashboard refund or a lost dispute for part of the charge). **Recommended:** the close refuses; the rest goes back by a remainder refund like P8c's (`refundTaskPaymentRemainder`), its own route and slice, after which the close succeeds. *Why:* a close never moves money, and a full refund would pay the funder twice. **Alternative:** the close itself refunds the remainder, then ends once the refund reads `succeeded`; one route fewer, but a close that moves money needs P8c's pre-call re-read and refund states inside it.

**4. The round's final state, the ledger and the event**

- **State.** The round ends `closed`, with `close_reason` `operator_close` (a new `CloseReason`), whatever state it was held in. Its hold and any refund of its own that `failed` are ended by the close and never sent again; `holds_room` counts a closed round with a close record as final, so the room may go public or be deleted once its rewards are final too. Rewards already `transferred` keep their payout search (section 11.11) and reach `paid_out` once the hold is gone. *Why:* `closed` already means "nothing more comes back to the funder", and P8b added no status either.
- **Record.** A new room step adds `idea_round_close`: the operator, the reason, the hold it closed, what Stripe showed (charge, refunded, lost, transfers counted) and the rewards it ended, IDs, amounts, codes and times only, joining the room's erasure first. *Why:* `task_payment_close`'s shape, so an operator's call stays auditable after the hold row is gone.
- **Ledger.** The round settles to 0 with its next call number, once. *Why:* nothing is owed any more; what Stripe took back from transfers made is Podster's loss, not the pilot's outstanding promises.
- **Events**, IDs only, no amounts, delivered to nobody: a new `idea_round.hold_closed`, subject the funder, with its label in the web's `event-labels.ts` in the same PR; and `idea_reward.refunded`, subject the payee, for each reward ended. History shows them by `sees_reward_event`'s list, as R7's are. *Why:* `idea_round.closed` already marks the owner's or 30-day close, and a second one on the same round would read as a second refund.
- **Later.** A dispute or refund that arrives after the close isn't followed, as section 11.11's known gap after `paid_out`: Podster absorbs it, and operators work it in Stripe's Dashboard. *Why:* the same gap paid tasks accepted on 2026-12-13 (option A).

**5. Settling a reward given up as `transfer_outcome_unknown`**

- **Recommended: yes, a settle like P8's**, from a reward in `needs_review` for `transfer_outcome_unknown`, or `release_confirmed` with an attempt of unknown outcome, once its last call is an hour old (`transfer_unclear` before), at its `version`, never by the funder or the payee (`self_review`). It works while the round is held, since it only reads and records. *Why:* without it the close in item 1 can never run on a round that has one, and the reward stays on the queue forever.
- **Matching.** The round's transfers share its `transfer_group`, and a reward's transfer carries no metadata, so the reward's own transfer is found by elimination: list the group whole (`has_more` false), set aside every transfer whose `tr_` the room already records, and check each one left is a test-mode USD transfer from the round's charge. None left: `transfer_failed`, so a confirm tries again as a new attempt. Exactly one left, for this reward's `final_minor`, to the account its attempt named, while no other reward of the round has an attempt of unknown outcome to that account for that amount: `transferred` with that ID. Anything else: `transfer_unclear`, nothing changes. *Why:* P8's `classify_transfers`, widened to a group many rewards share, refusing whenever two rewards could own the same transfer.
- **After.** `transferred` settles the round's ledger count lower, writes the payout read row and its index rows (section 11.11), and records `idea_reward.transferred`; `transfer_failed` records `idea_reward.transfer_failed`. No new event or state. On a held round a `transfer_failed` reward is then refused new attempts (`payment_locked`) and ended by the close.
- **Engineering choice, no money:** naming the reward in each new transfer's `metadata` would let a later settle match it directly; the elimination above still covers transfers made before.

### 11.11 As built: Paid out for idea rewards

**Architect**, Proposed, settled in this PR's review (issue 919). Where this differs from 7.5, 11.3 and 11.10, this wins. Section 7.5 already lists `paid_out` as a promised reward's last state, and 11.3 the `idea_reward.paid_out` event; this is how a reward reaches it, by paid tasks' "Paid out" ([PAID-TASKS.md section 9](PAID-TASKS.md), PR 1171), reused, not forked.

- **The rule is paid tasks'.** A `transferred` reward becomes `paid_out`, final, once Podster finds its transfer's money in a payout of the payee's connected account that Stripe reports `paid`. The search is the same code (`workspace::payment_payout::search`) and the same pure rules (`podster_core::payment_payout`, which `podster_core::idea_rewards` reaches through `observe` and `unmatched_after`, never a copy): the transfer, read from Stripe, must still name the account recorded at the operator's confirm as its destination; its `destination_payment` is matched only through a payout's balance-transaction `source`, never by time or amount; manual payouts are passed over; a failed or canceled payout's money is followed to the later payout that carries it back; at most five pages of payouts and ten payouts' transactions a search, past which nothing moves. `pending`, `in_transit`, `failed` and `canceled` only update `payout_status`. Only `transferred` moves, so a late read never moves a reward an operator or a review moved. Reads only, with the restricted test key; no money moves.
- **When.** Room step 128, `idea_reward_payout_read`: one row a reward once it's `transferred`, when its payout is next searched for. The first search is due six hours after the transfer, then every six hours while it stays `transferred` (`PAYOUT_RECHECK_MS`, paid tasks' holding re-read), or at once after a payout nudge. A transfer read that fails finds nothing: only the sixty-day rule below can move the reward then, as for a paid task whose search failed, and the next search waits its six hours. The room's alarm searches three a pass (each search is at most 16 calls), only while the key is a test key; the kill switches don't stop it (section 7.6). The step also rebuilds `idea_reward` to take the review reason `payout_unmatched_sixty_days`, every row and other check kept.
- **Disputes.** A dispute is on the round's charge, not the reward, and the room records it as the round's hold (section 11.10), which doesn't tell an open dispute from a lost one. While the round's hold is `dispute`, or a read of its charge that a dispute or refund nudge owed hasn't been made yet (`read_owed`, which also holds the room, `payments_open`), a `paid` payout is only recorded and the reward stays `transferred`, not final, as a paid task with a dispute open does; it becomes `paid_out` on the first search after the hold lifts. A hold that never lifts (a lost dispute) keeps the reward `transferred` and its room non-final until operators close the hold, the follow-up section 11.10 already gates `IDEA_REWARDS` on.
- **Sixty days.** A reward still `transferred` with no `paid` payout found 60 days after its transfer, and no dispute hold or owed charge read, goes to `needs_review` (`payout_unmatched_sixty_days`), whatever this search saw recorded first, with an ID-only `idea_reward.needs_review` event, and is never searched again. It's on the operators' queue, where neither a refund to the funder (`decide_reward_refund`: a transfer was made) nor a transfer (`decide_confirm`) is possible: its money left Podster, and operators check the payee's payouts in Stripe's Dashboard. It keeps its room from going public or being deleted (`payments_open`), as any reward not final does.
- **Finality.** `paid_out` is final, as a paid task's is: it frees the room (`payments_open` counts only rewards not `paid_out` or `refunded`), and nothing searches the reward again. `paid_out` is taken on Stripe's `paid`, though Stripe can still fail a payout after it; such a late failure isn't followed. **Known gap, the same as paid tasks' (Architect-accepted 2026-12-13 for paid tasks, option A):** after `paid_out` nothing reads the reward or the round's charge for it again, so a dispute opened later or a refund made outside Podster isn't recorded against the reward, and the room may by then have been deleted or made public. Podster absorbs that loss as the platform liable for its connected accounts, and operators work it in Stripe's Dashboard, never through the room.
- **Payout nudges.** A payout nudge names a payout Podster never made. The API routes it, as for paid tasks, by the account's own `stripe_object_index` row to the person who holds it, and then, beside paid tasks' paid-work fan-out, by the reward's own index rows: kind `idea_reward_payout`, keyed `<account>/<reward>` (no Stripe ID holds a `/`, so the key never answers a real object's lookup), the room, and the reward's ID in the task column. The row is written when the transfer is made and again on each search, so one whose write failed is found from the next search on. The newest 50 rows for the account are read; each room is asked to mark due only its rewards still `transferred` to that account (`due_after_nudge` as a paid task's: a later search is brought to now, one already due moves on by a millisecond). The rows authorize nothing; a row naming another room's reward, or a reward moved to another account, marks nothing. No D1 migration: `kind` is a free lower-case code.
- **Who sees it.** Unchanged (ruling 92): the payee, the owner, human admins and operators see `paid_out` and `payout_status`; anyone else, a Coordinator included, still sees `transferred`. The event is ID-only, actor `podster`, subject the payee, delivered to nobody, shown in history only to `sees_reward_event`'s list, as `idea_reward.transferred` is.
- **Contracts.** `IdeaReward.review_reason` gains `payout_unmatched_sixty_days`; `status` and `payout_status` say how `paid_out` is reached; `receiveStripeNudge` says a payout nudge also reaches rewards. No route, capability or field is added.

## 12. Slice plan

**Architect**, Proposed. One PR per slice, "Part of #919" until the last. Contract and migration slices merge one at a time, per CLAUDE.md.

| Slice | What | Depends on | Status (2026-12-15) |
| --- | --- | --- | --- |
| **D0 demo design pass** | A design agent, whose brief says so, adds to `apps/demo`: the Settings → General **Ideas** switch with the monthly limit; the **Submit idea** sheet with the prompt, Title, Description, Attachments, the reward line and "N of M left"; the submitter's **My ideas**; the triagers' **Ideas** inbox with Accept (new task or existing task, attachment ticks, raise reward), Reject (reason), Duplicate (picker), Reopen, Archive, Block; the "From an idea" line on a task. **No reward or round panel** ([ruling 35](RULINGS.md#ruling-35) amends this row): rewards wait on Q1 to Q7 and are designed with them. Merged after an independent spec review against this document (PR 933) | This doc reviewed | Built, [PR 933](https://github.com/thachp/podster/pull/933) |
| **I1 contracts** | Every phase-1 route and error code in `openapi.yaml`; `capabilities.yaml` unchanged, checked | D0 | Built, in [PR 942](https://github.com/thachp/podster/pull/942) |
| **I2 room migration** | `idea_settings`, `idea`, `idea_attachment`, `idea_status_change`, `idea_block`, `task.from_idea` | I1 | Built, in [PR 942](https://github.com/thachp/podster/pull/942) (room step 93) |
| **I3 core and policy** | Pure state machine, limits and month counting in `crates/core`; who-may in `crates/policy`, agent refused on every route | I2 | Built, in [PR 942](https://github.com/thachp/podster/pull/942) |
| **I4 API** | Switch, submit, edit, withdraw, triage, accept-to-task in one transaction, archive, erase, block, events, notifications | I3 | Built, in [PR 942](https://github.com/thachp/podster/pull/942) |
| **I5 attachments** | Linking scanned uploads to ideas; offering them as task input assets on accept | I4 | Built, [PR 948](https://github.com/thachp/podster/pull/948) (room step 95) |
| **I6 web** | `apps/web` screens following D0 | I5, D0 | Built, [PR 947](https://github.com/thachp/podster/pull/947) |
| **I7 staging acceptance (phase 1)** | Acceptance checks below without rewards, run against staging; report under `docs/` | I6 | Run on staging 2026-12-15, 48 passed, 0 failed, 3 not run ([report](../ideas-919-staging-report.md), PR 1253); rerun with erase, withdraw, archive and restore, blocks, recognition and a person Coordinator, 78 passed, 0 failed, 3 not run (part 3) |
| **R0 owner answers** | Q1 to Q7: **answered 2026-12-04**, each as recommended, plus the ACH rule for charges over $1,000 | — | Done 2026-12-04 |
| **R1–R9 rewards**, section 12.1 (approved design, test mode, off behind `PAID_TASKS` and `IDEA_REWARDS`; live money needs counsel and the owner) | Contracts; room migration (`idea_round`, `idea_reward`); reservations in `crates/core`; round funding, refund and close on the paid-tasks Stripe client and nudges; transfers with operator confirmation; web; staging acceptance in Stripe test mode with `IDEA_REWARDS` on | R0, paid tasks P5 to P8 merged | See section 12.1 |

### 12.1 Phase 2 slices (rewards)

**Architect**, Proposed: the R1 to R9 row above, split into PRs of reviewable size for issue 919's phase 2. Each is "Part of #919", test mode only, and keeps `IDEA_REWARDS` unset everywhere. Every money step follows [the lifecycle checklist](../security/lifecycle-checklist.md) where it refunds or reverses. The two migration slices (R3, R4) and the contracts slice (R2) each merge alone, one at a time.

| Slice | What | Depends on | Status (2026-12-15) |
| --- | --- | --- | --- |
| **R1 demo** | `apps/demo`'s **Idea rewards** feature section: the owner's round (open, Checkout, funded, close, refund requested and then refunded), the reward line and the plain-terms line (Q7) on the send form, the reward on the idea sheet, raising it in the accept panel or adding one to an idea that reopened with none, a sender waiting for payouts and the 60-day review that may refund the funder, a failed transfer, the operator's confirm, and "What can go wrong" for the last of the money and the switch off. It amends [ruling 35](RULINGS.md#ruling-35)'s "no reward panel" for phase 2 only. Merged after an independent spec review | R0 | Built, [PR 1074](https://github.com/thachp/podster/pull/1074) |
| **R2 contracts** | Every reward route and schema at once, all `person_only`, with `rewards_off`, `reward_budget_short`, `reward_not_eligible` and `idea_rewards_limit` named in summaries until the slice that answers them; a check that no capability reaches a reward | R1 | Built, [PR 1086](https://github.com/thachp/podster/pull/1086) |
| **R3 room migration** | `idea_round` and `idea_reward` (section 11.1), on the next free room step, alone | R2 | Built, [PR 1096](https://github.com/thachp/podster/pull/1096) |
| **R4 pilot ledger migration** | The deployment-wide limit of section 7.6 (2,000 USD of idea rewards funded and not yet transferred or refunded), held apart from the paid tasks' 5,000 USD: a forward-only migration step of the pilot ledger's object (`paid_tasks_ledger`, the one deployment-wide `Principal` that already holds the paid-tasks limits), merged alone, before any round can be funded | R2 | Built, [PR 1110](https://github.com/thachp/podster/pull/1110) |
| **R5 core and policy** | The pure round and reward state machines, `available` and the reservation rules of section 7.4 (a reservation belongs to one round; closing ends every one not promised, whatever the idea's state), eligibility (never the owner, a human admin, the funder or an agent), the Q6 figures, the ledger's rule | R3, R4 | Built, [PR 1097](https://github.com/thachp/podster/pull/1097) |
| **R6 rounds** | Open, Checkout, funded only on Podster's read of a succeeded payment (ACH asynchrony as section 7.3), close and the 30-day close with one partial refund shown as requested until Stripe confirms it; reservations at submit, commit at accept, release on reject, duplicate and withdraw; `payments_open` on room deletion and going public; reserve and close in the R4 ledger | R5, paid tasks P5 to P8 merged | Built, PRs [1128](https://github.com/thachp/podster/pull/1128), [1136](https://github.com/thachp/podster/pull/1136), [1137](https://github.com/thachp/podster/pull/1137) |
| **R7 transfers** | The operators' queue and confirm, one transfer per reward with `source_transaction` and an ID-built idempotency key, `transfer_failed` retried as the next attempt, `awaiting_payee` and its 60-day `needs_review`, which may refund that amount to the funder; failed round refunds, and charges held for a dispute or a Dashboard refund (section 11.10) | R6 | Built, [PR 1145](https://github.com/thachp/podster/pull/1145) |
| **R8 web** | `apps/web` screens following R1 | R7, R1 | Built, [PR 1170](https://github.com/thachp/podster/pull/1170) |
| **R9 staging acceptance** | IR-01 to IR-04 in Stripe test mode, after the owner sets `IDEA_REWARDS` on staging; report under `docs/` | R8 | Not run: the owner's (needs `IDEA_REWARDS` on staging) |

**Acceptance checks** (from the issue). Phase 1's, ID-01 to ID-08, ran against staging on 2026-12-15 ([report](../ideas-919-staging-report.md)), ID-06 as amended by issue 952; IR-01 to IR-04 haven't run:

| ID | Scenario | Required result |
| --- | --- | --- |
| ID-01 | Submit with and without attachments; blank title or description | Accepted; `invalid_argument` for blanks |
| ID-02 | Fourth idea in a month with the limit at 3; new month | `idea_limit`; allowed again |
| ID-03 | Accept into a new task; into an existing task; reject; duplicate | One task or one link; reason shown; no reward on reject or duplicate |
| ID-04 | Two triagers accept the same idea at once | One succeeds, the other `version_conflict` |
| ID-05 | Ideas off, then on | Submit refused, triage works, nothing lost, committed rewards unchanged |
| ID-06 | Agent (coordinator included) on every route | `person_only`; nothing changes. *Amended by [#952](https://github.com/thachp/podster/issues/952) ([PR 973](https://github.com/thachp/podster/pull/973), [ruling 59](RULINGS.md#ruling-59)): an agent may submit through the one agent route when the room opts in, with the fixed allowance; every other Ideas route stays `person_only` for agents.* |
| ID-07 | Member, guest, outsider, public visitor read an idea | Own only, or 404 |
| ID-08 | Logs, events, notifications during ID-01 to ID-07 | IDs and codes only |
| IR-01 | Accept at the advertised reward; at a raised reward; try to lower | Committed at shown or raised; lowering refused |
| IR-02 | Budget runs out; simultaneous accepts on the last funds; repeated accept | Paid submissions pause; one commit, `reward_budget_short`; one transfer |
| IR-03 | Owner, admin or funder submits | No reward shown; `reward_not_eligible` at accept |
| IR-04 | Round closes with committed, reserved and spare funds | Spare refunded once; committed still paid |

## 13. Questions for the owner

Each has the architect's recommendation. **On 2026-12-04 the owner answered "Yes, accept rest"**, so each recommendation below is the owner's decision, accepted as recommended. The questions stay as asked. Everything else in this document is the architect's to rule.

1. **Should accepted ideas earn money at all, and where?** Recommended: yes, as a second phase after Ideas ships with recognition only, in Stripe test mode only, in private rooms only, behind `PAID_TASKS` and a new `IDEA_REWARDS` switch that stays off until you turn it on. It narrows the free-pilot ruling the same way paid tasks did; live money needs its own ruling and the counsel review paid tasks' question 9 requires. **Answered 2026-12-04:** yes, as recommended: phase 2, test mode, private rooms, behind `PAID_TASKS` and `IDEA_REWARDS` (off).
2. **How is the ideas budget funded?** Recommended: a **funded round**: the owner pays the budget once by card through Checkout, Podster holds it for at most 30 days (one open round per room), each accepted idea is paid as a transfer from that charge, and whatever isn't committed is refunded at close. Reserved rewards on ideas still untriaged at close lapse, shown to the submitter. Not taken: charging per acceptance, which holds no pool but leaves submitters with unfunded promises. This holds an unassigned pool, which paid tasks left out of scope. **Answered 2026-12-04:** the funded round, as recommended. The owner added that a funding charge over $1,000 is paid by ACH Direct Debit ([section 7.3](#73-funding-a-funded-round)).
3. **Who funds and who may be paid?** Recommended: only the room's owner funds, as an operator-approved payer. Only the submitter is paid, as an operator-approved, Stripe-ready payee; never the room's owner, its human admins, or the round's funder, and never an agent. A committed reward stays owed to a submitter who later leaves the room. **Answered 2026-12-04:** as recommended.
4. **Does an operator confirm each reward transfer in the pilot?** Recommended: yes, as for paid tasks, before Podster creates the transfer. **Answered 2026-12-04:** yes, as recommended.
5. **May signed-in people outside a public room submit ideas from its public page?** Recommended: no, not now. It is the first write path into a room for someone with no place in it, and would need its own abuse and caching design. The pilot invites its product users as guests instead. **Answered 2026-12-04:** no, as recommended.
6. **What are the reward limits?** Recommended: base reward 5 to 100 USD, a round 25 to 500 USD, at most 2,000 USD outstanding across the pilot, no Podster fee with Podster absorbing Stripe's costs, and 60 days for an accepted submitter to become payout-ready before operator review (which may refund that amount to the funder). **Answered 2026-12-04:** the recommended figures.
7. **What do submitters agree to about their idea?** Recommended: for the sandbox pilot, one plain line on the form, that the room may use the idea freely and owes nothing unless it was accepted with a reward shown, written fresh; before any live money, counsel reviews it with the payer and payee terms, since paying for suggestions may raise intellectual-property, prize and tax questions this design didn't check. **Answered 2026-12-04:** as recommended: one plain line in the sandbox, counsel before live money.

## 14. What this design checked, and what it didn't

- **Read:** issue #919 (no comments); `CLAUDE.md`; `PRODUCT.md`'s participation, presets, inbox, scope and decisions 239 to 247, 276 and 278; `ACCESS-CONTROL.md`'s matrix; `ARCHITECTURE.md`'s CQRS and notifications sections; `PAID-TASKS.md` in full; `CYCLES.md` and `DECISIONS.md` for the switch and triage patterns; `UPLOAD-POLICY.md`; the architect's [rulings](RULINGS.md) [1](RULINGS.md#ruling-1) to [32](RULINGS.md#ruling-32); a search of `apps/demo/index.html` for any Ideas screen (none).
- **Not checked:** anything on Stripe, including whether one charge funding many transfers by `source_transaction` behaves as Stripe documents for a pool held up to 30 days; that is the rewards spike's. The legal and tax nature of paying for ideas. OM.Farm, which this design didn't read. No code, contract, migration or cloud change.
