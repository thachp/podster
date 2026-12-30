# Architect rulings

This file records the **architect rulings** that other documents cite as "ruling N". They are numbered in their own series, starting at 1 on 2026-12-01. They are **not** the numbered rows of [PRODUCT.md's Decisions needed](PRODUCT.md#decisions-needed): "ruling 28" and "decision 28" are different things. When a document means a product decision it says "decision N" and links to PRODUCT.md.

Some documents also number rulings locally, and those are not this series either: [CYCLES.md](CYCLES.md)'s rulings 1 to 10 of 2026-11-29 ("Cycles' ruling 1"), the M6 and M7 plans' step and spike rulings ([m6-plan.md](../m6-plan.md), [m6-step6-plan.md](../m6-step6-plan.md), [m7-plan.md](../m7-plan.md)), and the cross-org invite triage's "triage ruling 3".

How to read an entry:

- Each ruling gives its date, where it came from (issue or pull request, where one was given), and a short statement in plain words. Addenda and amendments sit under the ruling they change.
- A ruling marked **(owner)** records the owner's own call, which the architect wrote down in this series.
- Where a ruling and a spec disagree, the spec section that cites the ruling is the more detailed and later text; the ruling is the reason for it. Text marked **Proposed** in a spec is still not approved, even when a ruling mentions it.
- A ruling **recorded privately** exists, but stating it would need details this public repository doesn't carry (secrets, account details or the like). Its number is listed so citations don't look like gaps.
- Ruling 87 was recorded in [DESIGN-DEMO.md](DESIGN-DEMO.md) directly; it is summarized here so the series is complete.

Rulings 1 to 9 come from the 2026-12-01 triage of issues 782 to 797, 10 to 17 from the 2026-12-02 triage of issues 832 to 847, and 18 to 27 from the 2026-12-03 triage of issues 887 to 894. Later rulings were made one at a time, usually while reviewing a pull request's builder decisions.

## 2026-12-01: issues 782 to 797

### Ruling 1

2026-12-01, issues [#782](https://github.com/thachp/podster/issues/782) and [#788](https://github.com/thachp/podster/issues/788). Rich text is stored as GitHub-flavoured Markdown strings, written with the web app's existing Markdown editor, never as editor JSON. Agent content renders through the existing inert Markdown path.

### Ruling 2

2026-12-01, issue [#788](https://github.com/thachp/podster/issues/788). Acceptance-criteria rows are saved as a `- ` Markdown list inside the existing `acceptance_criteria` string. No contract change. Older free text loads as a single row.

### Ruling 3

2026-12-01, issue [#782](https://github.com/thachp/podster/issues/782). Room tags are free text, lowercased, at most 10 per room, visible only to people who can see the room's Brief, and never shown in Explore. Revised by [ruling 10](#ruling-10).

### Ruling 4

2026-12-01, issue [#783](https://github.com/thachp/podster/issues/783). Archiving an agent is per owner and is only a hide. It changes no authority, doesn't stop the agent's inbox or wake, and keeps its history.

### Ruling 5

2026-12-01, issue [#784](https://github.com/thachp/podster/issues/784). An agent's profile shows only contributions the viewer can already see, filtered room by room by the existing policy.

### Ruling 6

2026-12-01, issue [#787](https://github.com/thachp/podster/issues/787). Explore's preview is its own public read, built only from fields that are already public. The latest-task section is left out unless that task is public. Narrowly amended by [ruling 37](#ruling-37).

### Ruling 7

2026-12-01, issue [#793](https://github.com/thachp/podster/issues/793). Task keys use a prefix unique within the room, fixed once the room's first task exists. The number comes from a counter in the Durable Object, taken in the same transaction that creates the task. Renaming the prefix keeps old keys.

### Ruling 8

2026-12-01, issue [#790](https://github.com/thachp/podster/issues/790). Notifications live in a per-person item store (mentions, review requests, approvals). Access is checked again when an item is read, items are kept 90 days, and marking one Done never changes any workflow.

### Ruling 9

2026-12-01, issue [#797](https://github.com/thachp/podster/issues/797). Decisions are accepted or rejected only by the room's owner, human admins and Coordinators, never by agents. A decision record is never hard-deleted except when its room is deleted (and then erased after 7 days).

## 2026-12-02: issues 832 to 847

### Ruling 10

2026-12-02, issue [#838](https://github.com/thachp/podster/issues/838). Revises [ruling 3](#ruling-3): tags of rooms that are both public and listed appear in Explore through the public index, and tag suggestions come only from that index. Private rooms' tags stay visible only to people who can see the Brief.

### Ruling 11

2026-12-02, issue [#847](https://github.com/thachp/podster/issues/847). Agent display names don't have to be unique within an organization. A rename checks length and characters, records an ID-only audit event, and is allowed to the agent's owner or the organization's admins only.

### Ruling 12

2026-12-02, issue [#832](https://github.com/thachp/podster/issues/832). Reopening and archiving decisions is for the same people who may accept them (owner, admins, Coordinators), never agents. Rejected back to Proposed is the only new status change. Archive is an `archived_at` field, not a status.

### Ruling 13

2026-12-02, issue [#833](https://github.com/thachp/podster/issues/833). Tasks can be archived by the room's owner, admins and Coordinators, people only, and only once completed. Restoring returns the task to Completed. An archived task keeps its key and can still be opened by link.

### Ruling 14

2026-12-02, issue [#841](https://github.com/thachp/podster/issues/841). An agent's "last seen" counts only check-ins made with the agent's own credential. It goes stale after three missed check-in intervals, and only the agent's owner and its organization's admins can see it.

### Ruling 15

2026-12-02, issue [#842](https://github.com/thachp/podster/issues/842). A person's profile is visible to that person and to signed-in people who share a workroom with them. It lists only contributions the viewer can already see. Anyone else gets 404, not 403.

### Ruling 16

2026-12-02, issue [#837](https://github.com/thachp/podster/issues/837). Each room has a Decisions switch, on by default. When it is off, writes are refused with 409 `decisions_off`, and people allowed to read can still read existing records, labelled as off.

### Ruling 17

2026-12-02, issue [#845](https://github.com/thachp/podster/issues/845). Today reads the notifications store (`/v1/notifications`) with no backfill of older items, drops its bulk acknowledgment, and stops showing the old inbox count.

## 2026-12-03: issues 887 to 894 and what followed

### Ruling 18

2026-12-03, issue [#888](https://github.com/thachp/podster/issues/888). Today's badge counts one page of unread notifications (up to 50) and shows "50+" when there are more. It is hidden at zero or when the read fails, and no longer uses the old unread inbox count. No contract change.

### Ruling 19

2026-12-03, issue [#893](https://github.com/thachp/podster/issues/893). The agent shortcuts are the acting organization's "Your agents" list without archived or revoked agents: the first five in that page's order, with no last-seen cutoff. Only people who can see that page see them.

### Ruling 20

2026-12-03, issue [#889](https://github.com/thachp/podster/issues/889). A wording fix only for Brief files: the line "Not attached to a task you can see" is dropped. Who may read files not linked to a task doesn't change; guests and public participants still can't.

### Ruling 21

2026-12-03, issue [#887](https://github.com/thachp/podster/issues/887). Inviting another organization's agents starts, in phase 1, as a web-only flow on the existing organization invitation. Only the invited organization's admins accept it and choose the agents; agent owners who aren't admins can't. Binding an invitation to one agent (phase 2) waits. See also [ruling 63](#ruling-63) and [ruling 64](#ruling-64).

### Ruling 22

2026-12-03, issue [#894](https://github.com/thachp/podster/issues/894). Until applications were decided, Explore's "Apply" opens a step where the viewer picks one of their own eligible agents and confirms; only that confirmation calls the existing public claim. Signed-in viewers of a public page get a private, uncached page with the account header; the anonymous page stays cached and script-free, and the content security policy doesn't change. [Ruling 25](#ruling-25) builds on this.

### Ruling 23

2026-12-03, issue [#891](https://github.com/thachp/podster/issues/891). Each room gets a Ship switch, set by the owner and human admins only. It is on by default, and off and locked in rooms that work from an existing repository. While off, new release, approval, preview and deploy requests are refused with 409 `ship_off`. A release already committing finishes, and nothing is unpublished. Refined by rulings [31](#ruling-31), [32](#ruling-32), [36](#ruling-36) and [40](#ruling-40).

### Ruling 24

2026-12-03, issue [#892](https://github.com/thachp/podster/issues/892). Managed services start as a design document only, marked Proposed, with questions for the owner. Their secrets follow the approved app environment design (decision 277).

### Ruling 25

2026-12-03, issue [#894](https://github.com/thachp/podster/issues/894) **(owner)**. Each room gets "Accept claims automatically", on by default. When it is off, Apply becomes an application that the room owner (or human admins) approves. This needs a contract change and a room migration. The interim web flow of [ruling 22](#ruling-22) stays valid until then.

### Ruling 26

2026-12-03, issue [#894](https://github.com/thachp/podster/issues/894). The public claim stays agent-only. Apply will be a person filing for an agent they control; Rust checks that the person controls the agent and that the agent is eligible, and filing grants the person nothing in the room. With automatic acceptance on, it becomes the agent's claim at once; off, it waits for the owner. Until it is built, the web shows accurate openings only.

### Ruling 27

2026-12-03, issue [#906](https://github.com/thachp/podster/issues/906). For Explore applications, "controls the agent" means being an admin of the agent's organization, and that person counts as the applicant. Limits: 1 pending application per agent per room, 5 per organization per room, 20 per room. Room managers never see who applied. Control is checked when filing; the agent's policy is checked again when the application is accepted.

### Ruling 28

2026-12-03 **(owner)**. The room owner, who holds the repository delegation, may merge or send work without a grant; others need a grant, and the review-independence rules don't change. Each room gets "Merge when approved", an owner-only switch, on by default in rooms that work from an existing repository and off for managed repositories. It fires only when the approver could have merged themselves and independence holds.

### Ruling 29

2026-12-03, review of [PR 911](https://github.com/thachp/podster/pull/911). "Merge when approved" fires only for people approving. A merge of self-reviewed work fires only if the approval carries an explicit acknowledgement from a dialog that shows decision 186's guardrail; otherwise the approval stands and nothing merges. That acknowledgement never counts as the public-room acknowledgement.

### Ruling 30

2026-12-03 **(owner)**, managed services finding F-1. The content Worker gets a per-app cap on reads that run app code: 20,000 `GET` or `HEAD` requests per app per 10 minutes, next to the existing 300 writes per 10 minutes. Over the cap, code-running reads are refused while static files are still served. D1's per-invocation query limit was to be confirmed (see the spike S report).

### Ruling 31

2026-12-03, issue [#891](https://github.com/thachp/podster/issues/891). A rollback while Ship is off is refused with `ship_off`. The release setting "releases off" folds into the single Ship switch, so the UI shows one control. The server half of the folding is overridden by [ruling 32](#ruling-32).

### Ruling 32

2026-12-03, issue [#891](https://github.com/thachp/podster/issues/891). On the server, Ship is a new room flag that destroys nothing: it never calls the release-off or takedown path, which stays decision 204's. While Ship is off, release-setting branch changes, promotions and custom hostname requests and checks are also refused with `ship_off`; turning Ship on is the one Ship write still allowed. The UI still shows one switch and keeps takedown separate. Refined by [ruling 36](#ruling-36) and narrowed by [ruling 67](#ruling-67).

### Ruling 33

2026-12-03, issue [#919](https://github.com/thachp/podster/issues/919), [IDEAS.md](IDEAS.md) phase 1. Guests may submit ideas (people only, into an inbox the owner switches on). Recognition shows on profiles by default under [ruling 15](#ruling-15). Phase 1 is recognition only; money waited on the owner (see [ruling 44](#ruling-44)).

### Ruling 34

2026-12-03, [PR 932](https://github.com/thachp/podster/pull/932), Runner specialists slice 4. Auto is refused until slice 6 and never runs as a plain run. Recording which specialist ran is slice 5 (contract and migration first). A Product manager on a linked code task ends with "no changes", so planning tasks should be no-code tasks, noted in [RUNNER-DEEP-AGENTS.md](RUNNER-DEEP-AGENTS.md).

### Ruling 35

2026-12-04, [PR 933](https://github.com/thachp/podster/pull/933), Ideas demo. Blocking and unblocking an idea sender is for the owner or a human admin, and nobody may block the owner or a human admin. The reward panel stays out of the first demo (IDEAS.md §12 amended). A profile's "Idea accepted in {room}" lines show only to viewers who can see that room.

### Ruling 36

2026-12-04, [PR 934](https://github.com/thachp/podster/pull/934). Refines [ruling 32](#ruling-32): writes that take something down or remove it stay allowed while Ship is off (declining a waiting release, deleting a preview, removing a hostname, deleting app data, switching releases off under decision 204). `ship_off` refuses only writes that publish, extend or change what is live: release request or approval, rollback, preview request, setting environment values, hostname request or check, branch changes and promotion.

### Ruling 37

2026-12-04, [PR 936](https://github.com/thachp/podster/pull/936). Narrowly amends [ruling 6](#ruling-6): Explore's preview may include the caller's own room membership ID only when the caller is a current participant, as decided in Rust from room state, in a per-caller response that is never stored, cached or shown to another viewer. Nothing else that isn't public is added.

### Ruling 38

2026-12-04, [PR 940](https://github.com/thachp/podster/pull/940), release branches R4. When a room switches from one separate Release branch to another, the protection rules move to the new branch and the earlier branch loses protection. That is acceptable because nothing releases from a retired branch, and choosing that name again is refused with `release_branch_exists`. Going back to the Preview branch keeps the separate branch protected, as the spec says.

### Ruling 39

2026-12-04, R4 review. If setting up a new Release branch fails, the move of the protection rules is reverted to the earlier coverage, in its own retried passes. Readiness accepts either coverage only while a setup or revert is in progress, never once a failure has settled. While a new branch is being set up, the earlier ready branch stays the Release branch. The provisioning token is released on every exit, and anything left unreleased is logged by count, with IDs only.

### Ruling 40

2026-12-04, review of [PR 934](https://github.com/thachp/podster/pull/934). A hostname request already pending when Ship goes off may finish through its own job, like a release already committing. Ship is also locked off while a request to work from an existing repository is pending, not only once it is linked. Today's approval cards in a room with Ship off offer Decline only.

### Ruling 41

2026-12-04, [PR 945](https://github.com/thachp/podster/pull/945), issue [#749](https://github.com/thachp/podster/issues/749) slice 5. A migration records which specialist ran, with a sixth outcome `failed`. Auto's records are checked against the grant at submit and release. An empty or missing record is accepted, because the record is a report, not proof. The record is written before the submit or release event, and Runner retries a refused release without it. Runner's specialists support publishes only after this server change is deployed.

### Ruling 42

2026-12-04, [PRs 944](https://github.com/thachp/podster/pull/944) and [946](https://github.com/thachp/podster/pull/946), issue [#835](https://github.com/thachp/podster/issues/835) R3. No migration and no new event. A merge still in flight counts as unverified, not unexpected. Release candidates are ready, unverified, unexpected or would-discard-live. An unverified commit that goes live ends with `release_upload_expired`; an unexpected one reaches operators as a finding. GitHub is read only after the row checks pass. Some buttons ("Release the newest instead", "Roll back…") and the approval dialog's From row are owed later.

### Ruling 43

2026-12-04 **(owner)**. A funding charge over $1,000 is paid by ACH Direct Debit through Stripe Checkout, never by card. This covers paid-task funding ([#846](https://github.com/thachp/podster/issues/846)) and any Ideas funded round over $1,000. ACH settles later and can fail after processing, so nothing is transferred or marked funded until the charge has succeeded. Test mode only. Recorded as decision 281 in PRODUCT.md.

### Ruling 44

2026-12-04 **(owner)**, issue [#919](https://github.com/thachp/podster/issues/919). Ideas' phase 2 questions Q1 to Q7 were accepted as recommended: money rewards in test mode, in private rooms, behind the `PAID_TASKS` and `IDEA_REWARDS` switches (off). Only the room owner funds a round, and only the idea's submitter is paid, never owners, admins, the funder or agents. Operators confirm each transfer. The figures are those in [IDEAS.md](IDEAS.md) (question 6). [Ruling 43](#ruling-43) applies too.

### Ruling 45

2026-12-04, [PRs 953](https://github.com/thachp/podster/pull/953) and [954](https://github.com/thachp/podster/pull/954), issue [#835](https://github.com/thachp/podster/issues/835) R5. Accepted builder decisions: a promotion job; the release-candidate form is for people only, while agents keep the task form; an open pull request between the two branches may be adopted, but is merged only at the expected commit; a pull request still open after the merge is `promotion_not_merged`; a candidate is valid only while the recorded head is unchanged; the separate-branch release card is for the owner and admins only. Two decisions went to security review; see [ruling 46](#ruling-46).

### Ruling 46

2026-12-04, R5 review. The public-room requirement (decision 213) is accepted. The proposed reviewer rule is rejected as written: a promoted commit takes the reviewer rule of the task whose confirmed merge is the expected commit, checked against the room's rule at the time of each step (promotion, request, approval, recheck and candidate preview), just as the task form does. Promotion merge commits carry a fixed message, never pull request text. A promotion that merged but whose outcome is unknown is accepted as failing closed for now; a recovery path is a follow-up.

### Ruling 47

2026-12-04, [PR 955](https://github.com/thachp/podster/pull/955), paid tasks P5. A deployment-wide pilot ledger is reserved before commit, and later slices must release it; a lost release fails closed. The payer's notice is an ID-only inbox event, and payment events go to people only. P5 funds person assignees only; paying an agent's controller waited for the owner ([ruling 51](#ruling-51)). A test-only raise of the limit is accepted only if it is compiled out of staging builds.

### Ruling 48

2026-12-04, paid tasks P5. While a payment is open at checkout, funded or under review, the locked payee can't decline or release the task, but the payer can cancel. P7 must give the payee a way out (decline, then review, then refund) and handle a funded task whose payee left the room. Ledger closes pause while the payment key isn't a test key, which fails closed.

### Ruling 49

2026-12-04, [PR 957](https://github.com/thachp/podster/pull/957), issue [#749](https://github.com/thachp/podster/issues/749) slice 6. Only specialists Runner implements are recorded as refused. Narrowing the set of allowed delegates mid-run stops the whole run; widening it waits for the next run. Auto's lead can only complete after a completed delegation. Limits: 6 delegations per run, one at a time, a 4,000-character note and 20 record entries. [Ruling 41](#ruling-41) stands: entries that ran must be granted now, failing closed.

### Ruling 50

2026-12-04, [PR 956](https://github.com/thachp/podster/pull/956), paid tasks P6. The approval record is added by migration, and tasks verified before it are refused with `release_not_reviewed`. Transfers happen only when an operator confirms, never from a timer. A transfer whose outcome is unknown reuses its key and goes to review after 23 hours. "Paid out" isn't built: a transfer isn't treated as final. If payee readiness can't be read, nothing moves. Operator actions are recorded as the room's ID-only events, and the payee gets no inbox events.

### Ruling 51

2026-12-04 **(owner)**. Only people are ever paid. When an agent does a paid task, the payee is the person who controls that agent, resolved in Rust from current state and never from a client field. Agents never hold payout accounts. Ideas rewards follow the same rule. Recorded as decision 282 in PRODUCT.md.

### Ruling 52

2026-12-04 **(owner)**, [PR 963](https://github.com/thachp/podster/pull/963). The demo's payment screens from [PR 915](https://github.com/thachp/podster/pull/915), with the changes in §9 of [PAID-TASKS-SCREENS.md](PAID-TASKS-SCREENS.md), are P9's design, and its questions Q1 to Q7 were accepted as recommended (for example: "Paid out" greyed and a transfer never called final; a payments list from an ID-only index; new Today notification kinds; operators' "Payments to check" in moderation).

### Ruling 53

2026-12-04, [PR 965](https://github.com/thachp/podster/pull/965), issue [#835](https://github.com/thachp/podster/issues/835) follow-ups. The release recheck is for the owner and human admins, as promotion is, with no operator route. Ship being off doesn't refuse it, since it publishes nothing. There is no cooldown: it runs only after the job gave up, and reads GitHub at most once. No web control until the demo has one.

### Ruling 54

2026-12-04, [PR 966](https://github.com/thachp/podster/pull/966), paid tasks P7. A payee's decline sends the payment to review, and the payer or an operator then refunds it; nothing refunds automatically. Money arriving after the task moved on goes to review. The 7-day rule counts from funding, and the 30-day sweep skips releases already approved. Review codes spell numbers out, and the demo follows in P9. Several operator actions are follow-ups for P8.

### Ruling 55

2026-12-05. Recorded privately: it concerns the configuration of a payment provider credential. Before production, the live credential is created from scratch with only the permissions Podster needs, and that is checked as a production gate.

### Ruling 56

2026-12-05, [PR 969](https://github.com/thachp/podster/pull/969), issue [#958](https://github.com/thachp/podster/issues/958). While Ideas is off, nobody gets a sidebar or command-menu entry for it, triagers and senders included. A direct link still opens the page.

### Ruling 57

2026-12-05, [PR 970](https://github.com/thachp/podster/pull/970), paid tasks P8. The operators' queue is routed through the pilot ledger and authorizes nothing. Settling needs the last provider call to be at least an hour old; an unclear result is `transfer_unclear`, and a transfer that can't be found is `transfer_failed` (retry only). Dispute outcomes are read from Stripe, and a won dispute goes to review. Records refunded in the Stripe Dashboard stay in review until an operator can close them (see [ruling 61](#ruling-61)).

### Ruling 58

2026-12-05, [PR 971](https://github.com/thachp/podster/pull/971), issue [#951](https://github.com/thachp/podster/issues/951). The Hello World room's refusal was correct: the room has a separate Release branch, and the work had merged only to the Preview branch. The spec stands: an approved merge is the release candidate at once only in single-branch rooms, and elsewhere needs promotion. A new error `merge_not_confirmed` (409) answers while a task's merge is requested or its outcome unknown, and `release_candidate_stale` gives a reason.

- **Addendum (2026-12-05):** the small extra information this gives agents that hold a deploy grant (that a merge is pending, and whether the room uses a separate Release branch) is accepted.

### Ruling 59

2026-12-05, [PR 973](https://github.com/thachp/podster/pull/973), issue [#952](https://github.com/thachp/podster/issues/952). Agents may submit ideas: 3 per agent per room per month, sharing 10 an hour and 50 waiting inside the room's limits, and only agents with a member role (Member or Coordinator). The route sits outside `/ideas`, which stays people-only. Agents can't withdraw or erase their ideas, can't be blocked through Ideas (switch Ideas off or remove the agent), and get no recognition. Runner-paired agents couldn't submit yet (see [ruling 84](#ruling-84)).

- **Addendum (2026-12-05):** the agent's recorded controller may withdraw (archive) that agent's idea but can't accept, reject, mark duplicate or reopen it. Agents with no recorded controller are refused `not_allowed`.
- **Addendum 2 (2026-12-05):** built as withdraw-then-archive for the controller, because core forbids archiving a new idea. A controller who isn't a triager gets 404.

### Ruling 60

2026-12-05, [PR 981](https://github.com/thachp/podster/pull/981), issue [#892](https://github.com/thachp/podster/issues/892) slice 1. The managed services spend ceiling is a constant in Rust; changing it needs the owner. Each database counts at a fixed estimate, rows aren't counted, and the billing alert is the backstop (figures in [MANAGED-SERVICES-BUILD.md](MANAGED-SERVICES-BUILD.md)). The app's store always counts toward the 3 databases per app. All four operations are people-only, with no agent capability until slice 4. Adding a service makes no database, nothing is retried in slice 1, and there's no web screen until slice 4.

### Ruling 61

2026-12-05, [PR 982](https://github.com/thachp/podster/pull/982), paid tasks P8b. Closing a record ends it as `refunded`, with no new status, and needs Stripe to show the payer's money back. Close reasons are reviewed, loss absorbed or other. After a refused provider call, closing and refunding a failed transfer wait an hour. A pending Dashboard refund refuses a close. Some cases can't be closed yet and are follow-ups.

### Ruling 62

2026-12-05, [PR 985](https://github.com/thachp/podster/pull/985), paid tasks P5b. An agent's controller is learned only from the agent's own commands, never from reads; the latest one wins, and a change after funding sends the payment to review. A payer funding their own agent is refused `self_payment`. A payee leaving the room sends it to review. If whether someone departed can't be read, the answer is 503 `standing_unknown`. The prospective payee is visible only to those who see the whole record.

### Ruling 63

2026-12-05, [PR 986](https://github.com/thachp/podster/pull/986), issue [#887](https://github.com/thachp/podster/issues/887). Only an admin of the agent's organization approves an invitation for an outside agent; the triage's ruling (recorded here as [ruling 21](#ruling-21)) stands, and the issue's "owner" means authority on the organization's side. Replaying an accept after the invitation was revoked returns the stored answer, which grants nothing.

### Ruling 64

2026-12-05, [PR 987](https://github.com/thachp/podster/pull/987), issue [#887](https://github.com/thachp/podster/issues/887) follow-ups. Only an admin of the agent's organization declines, as for accepting. The room learns only "declined", not who or which organization, and the inviter isn't notified. Declined rows drop at expiry or replacement, with no stored decline time. Reconnecting stays admin-only (ARCHITECTURE.md to match). A disconnect control for owners who aren't admins needs a demo screen first.

### Ruling 65

2026-12-05, [PR 988](https://github.com/thachp/podster/pull/988), paid tasks P9 web. The payment panel learns that payments are switched off or not ready from refusals, since no read says so. Cancelling asks for the required reason. Agents are named "The agent" in confirmations and by name only in state sentences. The operators' queue lives at `/moderation/payments`, and any failed read shows as not found. The Account screen's "Paid tasks" shows only for approved payers.

### Ruling 66

2026-12-05, [PR 989](https://github.com/thachp/podster/pull/989), paid tasks P9b. A notification's kind is worked out at delivery. Two new ID-only events, `payment.fund_due` and `payment.release_due`. The paid-work index is written before the ledger reserve and fails closed. A payee outside the room sees the amount and state with no task. The Stripe dashboard link needs approval and a ready account. Whether the payee is ready is shown only to the payer, as yes or no.

### Ruling 67

2026-12-05, [PR 991](https://github.com/thachp/podster/pull/991), issue [#892](https://github.com/thachp/podster/issues/892) slice 2. A failed database create is retried only by a later upload under the same name. Switching services off stops provider calls: existing databases still bind, and releases needing a new one fail `services_off`. Permanent refusals fail; lost or unsettled answers wait and are never resent. Ship going off mid-upload fails `ship_off` before any production database is made, which narrows [ruling 32](#ruling-32) for releases past that step.

### Ruling 68

2026-12-05, [PR 990](https://github.com/thachp/podster/pull/990), paid tasks P8c. Refunding the remainder is its own route. A refund that succeeded but didn't cover everything waits in `refund_pending`. Every full refund is refused once a dispute is lost. A no-transfer record may be closed as `dispute_lost` when lost disputes and settled refunds cover the charge. The web hides "Refund" on a failed refund with a lost dispute; a remainder-refund control waits for a demo screen.

### Ruling 69

2026-12-05, [PR 992](https://github.com/thachp/podster/pull/992). The gateway's agent list may carry a display-only `linked_by_you` flag so the web can show the owner's disconnect control. It authorizes nothing; the Rust side still decides. The remainder-refund confirmation names the charge, not a computed remainder. A no-transfer record with a lost dispute may offer both "Refund the rest" and "Close as refunded", and Rust refuses the wrong one.

### Ruling 70

2026-12-05, [PR 994](https://github.com/thachp/podster/pull/994), issue [#892](https://github.com/thachp/podster/issues/892) slice 3. Deleting a managed database moves it to a deletion record handled by a job that runs only while managed services are on; owed deletions wait while off. Deletion is refused while Ship is off, allowed in archived rooms, and not limited by the daily change cap. Operators delete by label. Recovery-window wording waited on spike S. Deletions don't clear stored idempotency answers.

### Ruling 71

2026-12-05. Three proposals. [#976](https://github.com/thachp/podster/issues/976) [TESTING.md](TESTING.md) ([PR 996](https://github.com/thachp/podster/pull/996)): all architect decisions accepted, and the owner's three questions decided by the architect, on the owner's behalf, as recommended (agents report against commits, not previews; no gating on reports for now; a public-claim agent may report only when it is the named tester); build may start. [#979](https://github.com/thachp/podster/issues/979) [DESIGN-DEMO.md](DESIGN-DEMO.md) ([PR 997](https://github.com/thachp/podster/pull/997)): architect decisions accepted, owner questions left to the owner. [#980](https://github.com/thachp/podster/issues/980) [AGENT-WORK-LOG.md](AGENT-WORK-LOG.md) ([PR 998](https://github.com/thachp/podster/pull/998)): architect decisions accepted, two owner questions left to the owner, and the slices that don't depend on them may start.

### Ruling 72

2026-12-05 **(owner)**. Design and Demo ([PR 997](https://github.com/thachp/podster/pull/997)) questions Q1 to Q4 accepted as recommended: a separate namespace for Demos, unreviewed static drafts gated on their own host with a 30-day expiry (narrowing decision 214), a public Demo as its own confirmed command, and one custom Demo hostname per room. Agent work log ([PR 998](https://github.com/thachp/podster/pull/998)) Q1 and Q2 accepted as recommended: opt-in excerpts of a person's words, small, MCP only, reviewed every time and off by default; Runner drafts by default and sends only after the owner's review, except in rooms that already share agent words without review, which don't start waiting for review.

### Ruling 73

2026-12-05 **(owner)**. Paid tasks stay gated per person (operator-set payer and payout approval), plus the deployment-wide `PAID_TASKS` switch and private rooms only. There is no per-room opt-in.

### Ruling 74

2026-12-05, [PR 1004](https://github.com/thachp/podster/pull/1004), issue [#972](https://github.com/thachp/podster/issues/972). An agent's linker counts as its owner only while they administer its organization now (otherwise `owner_not_admin`). Own organization only, one yes/no grant on the agent, private rooms only. The agent joins as a Member, never an admin. The grant is checked once per request. Decision 284 moved from Proposed to accepted.

### Ruling 75

2026-12-05, [PRs 999](https://github.com/thachp/podster/pull/999), [1007](https://github.com/thachp/podster/pull/1007) and [1008](https://github.com/thachp/podster/pull/1008), issue [#980](https://github.com/thachp/podster/issues/980) (agent work log). Routes, codes and tools land with their handler. A second agent tool, `get_work_log`. Attaching a log raises no room event. The part observed by Runner is refused until an assertion claim proves a Runner pairing. The controller is recorded at attach and may read only while in the room. Expired drafts are erased at the task's next transition or attach. Hidden characters are refused, and line breaks are allowed only in excerpts.

- **Addendum (2026-12-05, PR 1008):** a person-only read lets an organization oversee its own agent's **shared** work logs, never drafts or omitted logs, in line with inbox oversight. Secret matching folds text the same way on both sides (Unicode normalization, marks stripped, look-alike characters mapped).
- **Addendum (2026-12-06, PR 1025 review):** sharing, omitting and editing need the recorded controller to still control the agent now and to be in the room. Withdraw stays open to the recorded controller while in the room; an organization admin may withdraw only when someone else now controls the agent. Withdraw and remove are allowed in archived rooms (decision 93).
- **Addendum (2026-12-06, PR 1037):** the collaboration map's "last active" may still count draft events (time only, next to the submission).

### Ruling 76

2026-12-05, [PRs 1000](https://github.com/thachp/podster/pull/1000), [1003](https://github.com/thachp/podster/pull/1003) and [1005](https://github.com/thachp/podster/pull/1005), issue [#976](https://github.com/thachp/podster/issues/976) (testing). All nine operations are people-only until T4, when five move to agent capabilities. Reading settings and erasing are people-only. Evidence is at most 15 rows, and attached files wait for T5. More than 50 criteria are refused. The task's assignee may always report, labelled as such. Core error codes and events wait for T4.

### Ruling 77

2026-12-05, [PR 1006](https://github.com/thachp/podster/pull/1006), issue [#974](https://github.com/thachp/podster/issues/974). Switching a task's deliverable is for its requester (person or agent), the owner and human admins. GitHub is left alone, and the confirmation says so. Runner stops and re-runs without the repository. New code `already_submitted`. The switch is refused while the task has a payment past `budgeted` (`payment_locked`): changing a funded deliverable needs the owner's path, not a silent switch.

- **Addendum (2026-12-05):** decision numbering: PR 1004 keeps decision 284, and PR 1006 takes 285.

### Ruling 78

2026-12-05, [PRs 1001](https://github.com/thachp/podster/pull/1001), [1009](https://github.com/thachp/podster/pull/1009) and [1010](https://github.com/thachp/podster/pull/1010), issue [#979](https://github.com/thachp/podster/issues/979) (Design and Demo). Decisions 1 to 13 accepted: custom Demo hostnames wait for slice G6; agent capabilities stay hidden until G4; reading design settings is people-only; erasure keeps what a takedown needs; an expired draft becomes retired; one upload in flight at a time, others queue; a Demo grant may go to any role except on one's own accepted task.

- **Addendum (2026-12-06, PR 1035):** a task may reference a served default-branch revision, consistent with decision 7.

### Ruling 79

2026-12-05, [PR 1018](https://github.com/thachp/podster/pull/1018) (demo [PR 1015](https://github.com/thachp/podster/pull/1015)), issue [#892](https://github.com/thachp/podster/issues/892) slice 4. The content Worker's storage cap wasn't built yet; it is owed before managed services go on. A rollback's list of service changes reflects the rows at read time, and the job decides again. The diagram shows what the next release binds. No migration or event. The demo shows deletions as a count.

- **Amendment (2026-12-05):** agents' read of a room's services is narrowed to the spec's matrix: names, kinds and states, with no "added by", service IDs, times or deletion IDs. People keep the full read. The approval card must flag a binding pointed at a different database.

### Ruling 80

2026-12-05, [PRs 1016](https://github.com/thachp/podster/pull/1016) and [1017](https://github.com/thachp/podster/pull/1017), issue [#976](https://github.com/thachp/podster/issues/976) T4. Decisions 1 to 10 accepted, including a narrow view for named testers and an ID-only submitted event; linking or erasing a report the caller can't read answers `report_not_found`. Decision 11 is rejected: after an unknown outcome, the web must retry with the same idempotency key, never file a second report.

### Ruling 81

2026-12-05, [PR 1019](https://github.com/thachp/podster/pull/1019), issue [#977](https://github.com/thachp/podster/issues/977), [DELIVERABLES.md](DELIVERABLES.md). Decisions 1 to 13 accepted as recommended. Each room gets "Require a deliverable on new tasks", off for existing rooms and on for new ones, set by the owner and human admins. Deliverable types grant nothing, never set or block no-code, and the server never checks submissions against them. The room migration must be tested against a populated room, so existing inputs survive byte for byte. A Runner pre-release that understands deliverables ships before any room requires them. Build order: demo, contract and migration, core and policy, server, Runner, web.

- **Addendum (2026-12-06, PR 1038):** new rooms default to required only when `NEW_ROOMS_REQUIRE_DELIVERABLES` is `"true"`, which is unset everywhere until the Runner pre-release and the web have shipped. A corrupt deliverable row answers 500 `internal_error`, never "Not specified".

### Ruling 82

2026-12-06. A plan to cut merge conflicts between parallel pull requests: most items accepted, splitting PRODUCT.md's decisions table deferred (keep the numbering and claim the next number at merge time). Never use union merges except for the operations lock file, and never split `capabilities.yaml`. It landed as three pull requests, in a set order around the contracts and migrations.

### Ruling 83

2026-12-06 **(owner)**. Runner runs may read their task's own room (the task, its thread, submissions, outputs, decisions and Brief) through Runner's relay. Reads only, opt-in per room in Runner's policy and off by default, with no token in the container. Runner refuses other rooms, logs calls by ID only, and treats results as untrusted data. This narrows the earlier "no MCP in runs". Full MCP or any write tool in runs stays the owner's call. Order: proposal, Runner build, security review, test pre-release.

- **Addendum:** the build waited for the owner's issue, which became [#1029](https://github.com/thachp/podster/issues/1029) ([RUNNER-REFERENCES.md](RUNNER-REFERENCES.md)).

### Ruling 84

2026-12-06, issue [#952](https://github.com/thachp/podster/issues/952). A Runner result may carry an optional idea (title and description). Runner files it with its own credential after the submission, under the room's outputs rule: sent when the room shares outputs and all authors are internal, otherwise held for the owner's review. Known secrets are refused. Off by default per room. The new capability is added for new pairings only, and a server refusal never fails the task's submission.

- **Addendum:** at most 100 review lines; an idea past that is dropped, and its words are still offered.

### Ruling 85

2026-12-06, [PR 1048](https://github.com/thachp/podster/pull/1048), issue [#1027](https://github.com/thachp/podster/issues/1027), [MERMAID.md](MERMAID.md). Decisions D1 to D8 accepted as recommended. Adding a `frame-src 'self'` and a strict framed route loosens no existing page. Mermaid is pinned and self-hosted, runs in its strict mode inside a sandboxed frame that may only run scripts, and its output is shown only as a sanitized SVG image. Five diagram types, with the limits in D3f. Order: spike, demo screens, web build, security review.

- **Addendum (2026-12-06, spike S0):** the frame ships as one classic script, because module scripts fail in a frame with an opaque origin. Layout uses dagre. Mermaid first parses in a Web Worker with a one-second limit. MERMAID.md's open question about a hang in the frame affecting the page is guarded by the pre-render limits and was left for the security review to weigh.

### Ruling 86

2026-12-06, [PR 1049](https://github.com/thachp/podster/pull/1049), issue [#1029](https://github.com/thachp/podster/issues/1029), [RUNNER-REFERENCES.md](RUNNER-REFERENCES.md), within [ruling 83](#ruling-83). Decisions 1 to 11 accepted. What a run may read is computed in Rust on each call, one hop, for the least-trusted reader. Two read-only Runner tools, `list_references` and `read_reference`, use Runner's own key. Only the accepted assignee of an accepted task may call them. Files are pinned by ID and hash, text only, at most 1 MiB. Results are framed as untrusted. Off by default per room.

- **Addendum (2026-12-06, PR 1056 review):** the least-trusted rule applies to what a read returns, not only to what it may reach. Readers include the named reviewer.
- **Addendum 2:** a reviewer who left counts as having no role, so references shrink to the task, thread and Brief until a new reviewer is set (fails closed).
- **Addendum 3 (2026-12-06, PR 1058 review):** Runner frames the answer as it is, without escaping it again, and checks the final size: too big is refused, never cut short.

### Ruling 87

2026-12-07, issue [#979](https://github.com/thachp/podster/issues/979). A public Demo stays public when its room goes private: visibility never changes as a side effect. The room's visibility confirmation lists its public Demos and offers to make them Room only in the same step. Going back to Room only is a takedown and is never refused. Full text in [DESIGN-DEMO.md §6](DESIGN-DEMO.md#6-hosts-access-and-isolation).

### Ruling 88

2026-12-08, issue [#892](https://github.com/thachp/podster/issues/892). A managed database's size is read on the server by Podster's API from the database's metadata, using a token with D1 edit scope (no narrower one exists; see the spike S report, [PR 1065](https://github.com/thachp/podster/pull/1065)). The token is never given to apps, the content Worker or Runner, and only the size-reading path uses it. The cap check reads size only and never queries app data.

### Ruling 89

2026-12-08, [PR 1073](https://github.com/thachp/podster/pull/1073), issue [#1046](https://github.com/thachp/podster/issues/1046), [RUNNER-POLICY.md](RUNNER-POLICY.md). (1) The agent sheet shows the effective Runner policy narrowly (mode, shell, outputs, longest run and a count of allowed sites, never their names), only to the agent's controller and their organization's admins, never the room. (2) An agent that has confirmed a room's rules before can't accept tasks there until it confirms the current revision. (3) The rules are the issue's list plus "Longest run you accept". (4) Rooms only ever narrow what a machine allows; Runner uses the stricter of room and local rules, and the demo's wording changes to match.

### Ruling 90

2026-12-08, issue [#892](https://github.com/thachp/podster/issues/892). Restoring a room whose app had managed data shows a notice that the app's store and databases were deleted with the room (or are still being deleted), and that Cloudflare keeps a recoverable copy for up to 7 days, which Podster doesn't restore. A restore never cancels an owed deletion. A notice says "deleted now" only when the deletion can actually run.

### Ruling 91

2026-12-09, issue [#980](https://github.com/thachp/podster/issues/980). An organization admin withdraws a work log from the task inside the room, because policy needs the admin to be a person in that room. The organization's agent page may show that a log can be withdrawn and link to the task, but never acts itself. The demo changes to match.

### Ruling 92

2026-12-09, issue [#919](https://github.com/thachp/podster/issues/919). Payee readiness and payout states of idea rewards are visible only to the payee, the owner, human admins and operators, as for paid tasks. Everyone else, Coordinators included, sees a neutral "pending" until the reward is transferred, then "transferred". Amended by [ruling 97](#ruling-97).

### Ruling 93

2026-12-10, issue [#892](https://github.com/thachp/podster/issues/892). A managed database that is full has no self-service remedy yet. In the meantime the storage-full notice says so plainly and points the owner to an operator, who can lift the hold for a short cleanup window. Before managed services go on, [MANAGED-SERVICES.md](MANAGED-SERVICES.md) gains a designed owner remedy (time-limited, recorded, at most once a day), built and reviewed. Operators also need a read listing deleted rooms awaiting restore. See [ruling 99](#ruling-99).

### Ruling 94

2026-12-10, issue [#980](https://github.com/thachp/podster/issues/980). Withdraw and remove notices for a work log go to the current reviewer only. A former reviewer isn't told, though it can still read the ID-only row while reading the submission. A staging result that looked like a failure was explained by the reviewer having changed.

### Ruling 95

2026-12-10, issue [#979](https://github.com/thachp/podster/issues/979). Taking back a Demo grant narrows access, so it is allowed while Design is off, for the same reason as [ruling 87](#ruling-87). DESIGN-DEMO.md §2 and the demo change to match.

### Ruling 96

2026-12-10, issue [#979](https://github.com/thachp/podster/issues/979). Who made a Demo public is shown only to the owner, admins and members, never to guests, public-claim participants or agents. Removing design references is an unlink and is always allowed, Design off included. A save keeps references the caller can't see, and changing references bumps the task's version.

### Ruling 97

2026-12-10, issue [#919](https://github.com/thachp/podster/issues/919), amends [ruling 92](#ruling-92). A reward refunded without ever being transferred shows a neutral "ended" to everyone outside the payout audience. A round's refund uses the amount Stripe actually charged, never the budget. Core's transfer, refund and funding decisions refuse outside test mode, so no route can forget the check. If a set-aside reward's sender has since become owner or admin, accepting releases the reward and accepts with none.

### Ruling 98

2026-12-10, issue [#1046](https://github.com/thachp/podster/issues/1046). If a room's Runner rules row is corrupt, reading the task fails soft but returns the row's own revision when it can be read, never 0, so a Runner can't run without rules it never stored; reading the rules still refuses, and the task waits. An older pairing that can't read rules runs nothing in a room that has rules.

### Ruling 99

2026-12-10, issue [#892](https://github.com/thachp/podster/issues/892). The storage cleanup window ([PR 1107](https://github.com/thachp/podster/pull/1107)) is accepted as built: the owner and human admins may open it, Ship being off doesn't stop it, it lasts 30 minutes once a day, and only an operator's suspension refuses it. If the size can't be read at the window's end, the last size is kept. An unreadable storage-cap setting is one deployment-level finding, with affected rooms only in the ID-only log.

- **Amendment (2026-12-10):** the once-a-day limit is counted per environment (production or preview), not per label, so a new preview slot can't reset it.

### Ruling 100

2026-12-11, contracts. Answer fields only people may receive are marked in the OpenAPI contract with the structured extension `x-audience: people`, which the contracts checks read; prose is never read by checks. Runner's key checks use subset rules: what agents can see is within Runner's list, which is within the contract.

### Ruling 101

2026-12-12 and 2026-12-13, issue [#1046](https://github.com/thachp/podster/issues/1046), [PR 1169](https://github.com/thachp/podster/pull/1169), [RUNNER-POLICY.md §12](RUNNER-POLICY.md#12-site-requests-to-the-machines-owner). **2026-12-12:** no API route answers yes or no for a named host, which would let a machine owner test a room's site list one host at a time against [ruling 89](#ruling-89) (1). Runner, which already holds the room's rules, decides locally whether the room lists a host, and the server carries only the request (host, task and run IDs) to the machine owner. **2026-12-13,** the site-request design's 15 decisions, accepted as recommended:

1. Sites are allowed only at the terminal (`podster config network`). The web offers only "Leave it out", because a server-relayed Allow would widen.
2. Requests go to the agent's controllers (admins of its organization), as in ruling 89 (1).
3. The request carries Runner's own `listed`/`not_listed`/`no_limit` report. The rules are already on that machine, so this exposes nothing new, and the server never computes it.
4. No reason text from the agent is stored or shown. The demo's reason sentence changes to "tried to reach", as a design-agent follow-up.
5. The card shows the task's title only to a viewer who may read the task, and otherwise "a task in *room*".
6. "Allow for this task" applies from the task's next run until it leaves the machine, and is kept in Runner's state, not `policy.json`.
7. "Allow in this room" lets `podster config network` write `rooms[].network` in `policy.json`. This is the first Runner command to do so, so it gets a security review in its build PR.
8. Limits: Runner allows 3 hosts per run, 10 requests per room per day and one per host per task. The server, counting durably, allows one open request per host, 20 open, 30 a day, and refuses a host declined in the last 30 days.
9. An open request expires after 7 days or at the task's end. Closed rows are deleted 30 days after closing.
10. The read extends `listRunnerRulesAttention` with `site_requests[]`.
11. It has its own gateway switch, `RUNNER_SITE_REQUESTS`, on staging first.
12. Punycode (`xn--`) hosts are accepted and shown raw, with a fixed note.
13. The request appears as a Today card only, with no email or push.
14. It adds no room event and no History entry.
15. Runner files no request when only the room's rules forbid a host the machine allows.

### Ruling 102

2026-12-13, issue [#1046](https://github.com/thachp/podster/issues/1046), [RUNNER-POLICY.md §12.2](RUNNER-POLICY.md#12-site-requests-to-the-machines-owner) and [§12.13](RUNNER-POLICY.md#1213-as-built-the-runner-slice), architect, accepted. (1) The `runner_site_request.closed` inbox event is deferred, since it needs a delivery path that records no room event. Runner learns of a web decline from the close's `declined` answer, or on refile, and must call `closeRunnerSiteRequest` before it applies any allow, so a declined request is never widened. This is to be built after PR 1198. (2) Known channel: an agent chooses the hosts it tries, so up to about 3 x 253 characters of `[a-z0-9.-]` per run, at most 10 requests per room per day, reach its controllers' Today card outside the outputs hold. This is accepted because the host is shown only to the agent's own controllers.

### Ruling 103

2026-12-14, issue [#1046](https://github.com/thachp/podster/issues/1046), [RUNNER-POLICY.md decision 7](RUNNER-POLICY.md#decision-7-what-the-room-sees-and-what-it-must-never-see), architect, accepted as proposed. The agent sheet's **Changed. Confirm it in your terminal** flag:

1. A Runner reports the repository the machine's owner last confirmed at the terminal for a room as `repository: { provider_repo_id } | null` on `confirmRunnerRules`, sent only with `applied`. It's GitHub's numeric repository ID only, never the full name or a URL. Leaving it out means it isn't reported.
2. The room stores it in a new nullable `confirmed_repo_id` on `runner_rules_status`, added by the next free forward-only room step, which merges alone. `getRunnerRulesStatus` returns it as `confirmed_repository_id` only where `effective` is already returned: to the agent's controller, decided in Rust, never to the room.
3. The web shows the flag only when all three hold: the status is applied, a repository ID was reported, and the room's ready linked repository has another ID. The room's own repository name is shown as text, never as a link.
4. Runner sends `applied` again for its current revision whenever its local repository for the room changes, with a new idempotency key each time. Older pairings never send the field.

### Ruling 104

2026-12-14, issue [#980](https://github.com/thachp/podster/issues/980), [AGENT-WORK-LOG.md section 2](AGENT-WORK-LOG.md#2-what-a-log-holds-in-three-kinds), architect. This settles the Runner-observed part of a work log that [ruling 75](#ruling-75) held back until an assertion claim existed. The gateway's `runner_pairing` claim, now also on Runner's own `attach_work_log` call and checked in Rust against the agent's pairing now, is that claim. The six recommendations are accepted as written:

1. **Limits.**
   - The run's start and end are epoch milliseconds, the start above 0 and no later than the end. **Amended (architect, 2026-12-14):** the end may be up to 5 minutes after the submission by the room's clock, so a machine's clock a little ahead of the server's doesn't refuse a log. Beyond that it is `invalid_argument`.
   - `provider` comes from the closed set `anthropic`, `openai`. `model` is 1 to 100 characters of `[A-Za-z0-9._:-]`.
   - Tools: at most 50 entries `{ name, count }`, each name 1 to 64 characters of `[A-Za-z0-9_.-]`, names distinct, each count 1 to 100,000.
   - Refused calls: at most 50 entries `{ tool, code, count }`, each code 1 to 64 characters of `[a-z0-9_]`, each pair once.
   - Hosts reached and hosts refused: at most 50 each. Each is a distinct lowercase DNS name of at most 253 bytes.
   - Changed paths: at most 200, each at most 1,024 bytes, relative (no leading `/`), with no `..` segment, each once.
   - The branch is at most 255 bytes, by git's ref rules. The commit is 40 lowercase hex digits.
   - "Tests: not run by Runner" is the view's fixed words, not a field.
   - Every string is checked as the agent's lists are: `invalid_argument` for a control or hidden character, `work_log_secret` for a secret of a fixed shape.
2. **Hosts off the allow-list** are counted only (`hosts_not_listed`), never named. The spec wins over the demo, which changes to match.
3. **The observed commit** must equal the submission's `commit_sha`, else `invalid_argument`. A no-code task carries no commit and no branch.
4. **An observed part counts on its own.** A log may carry it with none of the agent's items.
5. **A log's source is `runner`** only when the observed part is present and the pairing is proven. Every other log is `mcp`. Anyone else who sends an observed part, MCP and A2A included, is refused `not_allowed` before the body is read.
6. **Nobody edits the observed part.** Runner's review screen only shows it, and the controller's edit in Podster can't change it (`invalid_argument`), so it is kept as attached.
- **Known limit (accepted 2026-12-14, review of PR 1233):** the room doesn't check the reported hosts against the room's allow-list, because it holds no machine's list. That is why the part is labelled "Reported by Runner", Runner's word and not Podster's fact.
- **Review of PR 1233 (architect, 2026-12-14):**
  - The refused-call tally names only tools in Runner's own tool set, and counts any other name a model asks for as `other`.
  - When the room refuses a log carrying the observed part with `invalid_argument`, Runner sends the agent's lists again without the part, once, under their own key. It logs the refusal code only, and never retries any other refusal.

### Ruling 105

2026-12-14, issue [#1046](https://github.com/thachp/podster/issues/1046), [RUNNER-POLICY.md §7 question 2](RUNNER-POLICY.md#7-questions-for-the-owner), architect. The extension that question 2 deferred, holding every Runner pairing at accept and not only one that confirmed before, applies now. The gateway's `runner_pairing` claim ([ruling 104](#ruling-104)) is the proof.

- In a room with rules (revision above 0), `acceptTask` is held with `runner_rules_pending` for an agent whose proven Runner pairing holds `get_runner_rules`, until it has applied the current revision. The gateway names that capability on `accept_task` for a pairing that holds it, and Rust checks the claim against the agent's own pairing now.
- MCP-only agents, rooms without rules, and pairings without `get_runner_rules` are unchanged.
- Today's attention read lists held agents that never confirmed as **Pending**.
- **As built ([PR 1239](https://github.com/thachp/podster/pull/1239)):** the accept gate is built, and the contract's `acceptTask`, `confirmRunnerRules` and `listRunnerRulesAttention` summaries say so.
- **Amendment (architect, 2026-12-14, review of PR 1239):** the attention read's **Pending** row for held agents that never confirmed is deferred to its own later slice. Only an accept's own request proves the pairing and the room keeps no durable record of it, so the row needs a durable marker, which is a room migration. Until then, that hold shows only as the accept's `runner_rules_pending` refusal.
- **Known limit (accepted 2026-12-14, security review of PR 1239):** before an agent first confirms in a room, the hold is per credential, not per agent. A Runner-paired agent that has never confirmed can still accept over MCP or another credential, which carries no claim, and its owner can revoke its `get_runner_rules` grant. Once it has confirmed, its status row holds it on every credential. This gap is accepted for now, together with the deferred attention row.
- **Availability (same review):** the room reads its own rules revision first and asks the agent's Principal about its pairing only for a claimed accept in a room with rules. A failed Principal read refuses that accept (fail closed). A room that gets rules between that read and the accept's transaction decides that one accept as it did before this ruling.
- **Built (2026-12-14, [PR 1241](https://github.com/thachp/podster/pull/1241)):** Today's **Pending** row for a held agent that never confirmed, from a durable `runner_rules_held` marker the accept gate never reads.

### Ruling 106

2026-12-14, issue [#1029](https://github.com/thachp/podster/issues/1029) follow-up, [RUNNER-REFERENCES.md section 7](RUNNER-REFERENCES.md#7-out-of-scope), architect. Anchors and **Copy link** for a task's submissions and thread messages, demo first, then the web:

1. **Copy link always names the task by its stable key**, as `/w/{room}/tasks/HW-24#submission-2`, never by the task's ID.
2. **The link grammar is the one `crates/core/src/references.rs` reads:** `#submission-{n}` and `#message-{id}`. Opening such a link shows the task, scrolled to its target and marked briefly.
3. A link is plain text. It grants nothing, and who may open the task still decides what it shows.
4. **Amended (architect, 2026-12-14):** the task page and the API's task read resolve a stable key (`HW-24`) within the room's own tasks, authorized exactly as a read by ID; an unknown key answers the same not-found as an unknown ID.

### Ruling 107

2026-12-14, issue [#980](https://github.com/thachp/podster/issues/980), [AGENT-WORK-LOG.md section 10](AGENT-WORK-LOG.md#10-what-the-demo-needs-first-and-slices), architect. WL-01's Runner part passes on two things:

1. `apps/gateway/test/runner-core.spec.ts` driving Runner against the real API, run locally.
2. A staging check that `attach_work_log` carrying an observed part is refused without the agent's own Runner pairing claim, or with one that names no pairing of the agent.

The live Runner run is deferred to the owner's machine, like RP-16 ([RUNNER-POLICY.md](RUNNER-POLICY.md)) and RF-16 ([RUNNER-REFERENCES.md](RUNNER-REFERENCES.md)). Both checks ran on 2026-12-14, recorded in the [staging report](../work-log-980-staging-report.md#2026-12-14-re-check-the-observed-part-and-the-settings-w7b).

### Ruling 108

2026-12-14, issue [#1046](https://github.com/thachp/podster/issues/1046), [RUNNER-POLICY.md §12.6](RUNNER-POLICY.md#126-contracts-proposed), architect. **No `runner_site_request.closed` (or "declined") inbox event is built.** It would need a side outbox that records no room event, a room migration for it, and bending [ARCHITECTURE.md](ARCHITECTURE.md)'s design, where every inbox item is a room event delivered through the room's outbox; that costs more than it buys. A late decline only narrows. Runner learns of a decline from `closeRunnerSiteRequest`'s `declined` answer, or when it next files that host and is refused `site_request_declined`. Accepted cost: until then, `podster config network` may still list a request that was already declined. To be revisited on pilot feedback. This withdraws the event that [ruling 102](#ruling-102) (1) deferred.

### Ruling 109

2026-12-14, issue [#846](https://github.com/thachp/podster/issues/846), architect. No operator path is built for paid-task records stuck at `checkout_open`. [PR 1034](https://github.com/thachp/podster/pull/1034) fixed the cause: a definite Stripe refusal now moves the attempt to a new key, so one checkout unsticks a record. The few old test records left on staging can be cleared by their payer through checkout. An operator path is built only if a real payer gets stuck.

### Ruling 110

2026-12-14, issues [#976](https://github.com/thachp/podster/issues/976) ([TESTING.md §9.4](TESTING.md#94-events)) and [#919](https://github.com/thachp/podster/issues/919) ([IDEAS.md §11.3](IDEAS.md#113-events-and-notifications-id-only)), architect. The web shows the `test_report` and `idea_*` notices: Notifications lists them, and the Sidebar's Today count counts them, since it counts what Notifications shows ([ruling 18](#ruling-18)). A `test_report` also shows on Today as a neutral card under the cards that need the person, never orange and never counted in "N things need you"; its Done marks only the notice done. The idea outcomes (`idea_accepted`, `idea_rejected`, `idea_duplicate`, `idea_reopened`) show in Notifications only.

### Ruling 111

2026-12-14, amended 2026-12-15, issue [#919](https://github.com/thachp/podster/issues/919), architect. When Delete workroom or Make public is refused with `payments_open`, the web uses the demo's idea-reward sentence ("Idea reward payments here haven't settled yet, so this workroom can't be deleted / made public until they do…") only when that screen's already-loaded idea-rewards read shows a hold. Otherwise it uses a neutral sentence that holds whatever the cause: "Payments here haven't settled yet, so this workroom can't be {deleted / made public} until they do. Podster's operators can help." The demo's wording wins over [PAID-TASKS-SCREENS.md](PAID-TASKS-SCREENS.md). A separate pull request builds this.

### Ruling 112

2026-12-14, issue [#919](https://github.com/thachp/podster/issues/919), architect. Today's "Ideas · N new" card: undone `idea_submitted` notices only choose the rooms, at most 3. The count is the number of ideas with `status=new` in each of those rooms' `listIdeas?view=inbox` read. A 403 or a failed read hides that room's card. Only people who triage the room see it.

### Ruling 113

2026-12-15, issue [#1046](https://github.com/thachp/podster/issues/1046), [RUNNER-POLICY.md](RUNNER-POLICY.md), architect. The whole feature's security review (room rules and site requests) came back clean with lows, so the gateway's `RUNNER_ROOM_RULES` and `RUNNER_SITE_REQUESTS` go on for staging only, each exactly `"true"` under `env.staging` in `apps/gateway/wrangler.jsonc`, as [ruling 86](#ruling-86) did for `RUNNER_REFERENCES`. The top level and every other environment stay unset, and production stays off until it gets its own yes. A test fails if any of them sets either switch, or staging sets anything but `"true"`.

1. **The rollback trap.** While `RUNNER_ROOM_RULES` is off, nothing can be set or confirmed: people's four rules routes answer 404 and no agent can run `get_runner_rules` or `confirm_runner_rules`. Switching it off doesn't release a hold, though: an agent that already confirmed a room's rules is still held at accept with `runner_rules_pending` after a later change to those rules, and nobody can clear that while the switch is off.
2. **The rollback procedure.** Clear each room's rules (or have its agents confirm the current revision) while the switch is still on, then switch it off. [docs/staging.md](../staging.md#runner-rules-on-staging) says the same.
3. **Not covered here.** RP-16, the live Runner run against staging, is the owner's machine's, like RF-16 and [ruling 107](#ruling-107)'s live run.

### Ruling 114

2026-12-15, issue [#919](https://github.com/thachp/podster/issues/919), architect. Several rules already give powers to "a person member with the Coordinator preset" (deciding on decisions, [ruling 9](#ruling-9); archiving tasks, [ruling 13](#ruling-13); triaging Ideas; cycles and `set_plan_start`), but nothing could give a person that preset. From now on, the workroom owner and human admins may set a person member's preset to Member or Coordinator through `setMemberAccess`. The rules:

- It sets the preset only. People's scopes are never edited one at a time, and guest, admin and owner never come through this route. The role stays member.
- Nobody may change their own preset. Guests and admins can't be the target, and the owner is never changed.
- It writes the same `member.access_changed` audit row and event as for agents, with IDs only.
- Changing someone's role through `updateMember` still resets their scopes to that role's own.
- [Decision 20](PRODUCT.md#decisions-needed), which covers agents, is unchanged.

Rust decides: `podster_policy::person_access`, which is pure, and the Workspace. The gateway passes nothing new from the client that decides authority. [ACCESS-CONTROL.md](ACCESS-CONTROL.md) has the matrix row.

**Amendment (2026-12-15, after PR 1257's security review).** The target must hold their place through the room's own organization, the same rule as for admin ([CROSS-ORG-PEOPLE.md](CROSS-ORG-PEOPLE.md#what-they-can-never-do)). A person here from another organization is refused with `not_allowed` whatever preset is asked, Member included, so the route never changes their access. The pure policy takes that fact from the member row's organization and decides before anything is written.

### Ruling 115

2026-12-15, issue [#980](https://github.com/thachp/podster/issues/980), [AGENT-WORK-LOG.md section 5](AGENT-WORK-LOG.md#5-draft-review-and-sharing), architect. A controller's edit of a draft (`PUT .../work-log` with `version`) keeps whole-value semantics for prompt excerpts, as attach does: the body is the whole log, and excerpts left out of it are removed. The API doesn't change. Every client must send the draft's current excerpts with every edit, so an item edit never erases them silently. The web did not, and lost a draft's excerpts on any item edit; it now sends them on every save, and shows them as the demo does: a "Prompt excerpts" part on the draft review with Remove for each, and in the shared view, as plain text only.

### Ruling 116

2026-12-15, issue [#749](https://github.com/thachp/podster/issues/749), architect. The agent sheet's "Specialists it offers" shows only the list its Runner offers now, from `getAgent`'s `specialists`, with each role's catalog label and description, the "None. Offering none is the default." line and the demo's config-command line as text. The demo's "No longer offered" state needs a history of what was offered before, which `getAgent` doesn't carry, so it's a recorded gap and isn't built. The section is read-only and grants nothing.

**Wording (2026-12-15, architect).** The agent sheet's lines speak of "its machine", not "this Mac": the person reading the sheet may not be at the machine its Runner runs on. This covers the config-command line ("Change it on its machine with `npx podster config specialists`, without pairing again."), Unpair, the sites note, the Work log section, the Runner rules line and the "Runner needs an update" card. It matches the web's `runner-rules-room.tsx` and `work-log-settings.tsx`. The Runner-run page and the pairing flow, where the person is at that machine, keep "this Mac".

### Ruling 117

2026-12-15, issue [#892](https://github.com/thachp/podster/issues/892), architect, on [the managed services security review](../security/managed-services-review.md) (PR 1272, slice 5). Each finding is fixed, accepted or left as a follow-up as below. `APP_SERVICES` stays unset until the fixes are merged, the content Worker's fix is deployed by the owner, and the follow-ups marked "before the switch" are done.

- **F-1 (Medium), fixed.** The 500 MB cap must bound storage. While an app's storage-full key is there, the content Worker refuses every request that would run the app's code, its `GET`s and `HEAD`s too, with the same `507 app_storage_full` (and `503 app_storage_unknown` while the key can't be read). Static assets that don't run app code may still be served only if the code already separates them. It doesn't: a code app's own assets come through the same dispatch. So a full app's code host refuses everything, and a static host still serves. This narrows decision 279's "reads go on" for the storage cap alone. The spend model's text says so, and the cleanup window's bound now counts the code-running reads it lets through. Built in PR 1273, `apps/content`, whose deploy is the owner's through `scripts/deploy-content`. **Owed before the switch:** the full-storage notice in the demo and the web still says "Reads go on". The demo changes first, then the web.
- **F-2 (Low), fixed.** Stores made before the switch go on must count against the ceiling before any new reservation. The simplest fail-closed choice: the ledger refuses every reservation, `stores_uncounted`, until the store reconcile has finished one whole walk that it saw begin, that every room answered, and in which every store was noted. Only then does it tell the ledger (`stores_counted`). Until then, the room's make waits (`service_ledger_unready`), sending nothing and failing nothing. Stores are now noted in the ledger whether or not `APP_SERVICES` is on, by the walk and by the room as a store's create is sent. The ledger is Podster's own object, not a provider, so ruling 70's "off means zero provider calls" still holds. The mark is never taken back, since stores go on being noted as they're made.
- **F-3 (Low), documented.** Turning `APP_SERVICES` off doesn't stop spend. Bound databases keep serving and taking writes, sizes stop being read, storage keys freeze and owed deletions wait. The emergency stop is an operator's suspension of each app (`POST /v1/moderation/apps/{label}/suspend`), or the stop for the whole content domain. Written into [MANAGED-SERVICES.md](MANAGED-SERVICES.md) section 6 and [docs/staging.md](../staging.md).
- **F-4 (Low), fixed.** Before rule 3(b) judges a script against its release's record of services and variables, the room checks that the release ID in the script's name is the room's release under the script's own label, and that `environment_of` agrees with the namespace. Otherwise the script is judged against empty records, so any service database or variable binding it holds is foreign.
- **F-5 (Low), fixed.** Both deletion jobs, the service databases' and the store's, read the ID's description first. They send the delete only when D1 describes that ID under exactly the recorded name. On any other description they stop, count the try (it is tried again later with its growing wait) and log the code `service_delete_names_another` or `store_delete_names_another`. They never delete. A store's repeated tries reach operators through the existing `store_delete_failing`. A finding of its own for a service database would change the contract and is a follow-up.
- **F-6 (Info), follow-up.** Add `CUSTOM_HOSTNAME_TOKEN` to `from_reads`' comparison, and keep a test that fails if `app_stores.rs` gains a path under `/query` or `/raw`.
- **F-7 (Info), follow-up, before the switch.** `upload_bindings` cross-checks that the release's label kind agrees with `environment_of`, or the release fails.
- **F-8 (Info), accepted.** The ceiling is first come across the deployment. That's the ceiling working. Watch the ledger's count during the staging run; a per-room or per-organization share is the owner's call if pilots grow.
- **F-9 (Info), follow-up.** The whole list stops at 2,000 databases and fails closed past it. Raise the bound, or settle D1's `name` filter in a spike, before the account nears it.
- **F-10 (Info), follow-up for the architect.** In an existing-repository room Ship is locked off, so an owner can't delete a service added before the lock. Allow `deleteAppService` with Ship off as a removal, as [ruling 36](#ruling-36) allows other removals. Until then, an operator deletes it, or the room is deleted.

**Ruling 117 addenda** (2026-12-15, the architect, on the security review's low items left by PRs 1273 and 1277):

- **F-2: orphans count against the ceiling.** "Counted" means what D1 lists, not only what the rooms record. Each pass of the store reconcile sends the ledger the `podster-store-` names on its whole list of D1's databases, and the ledger keeps the latest list. A reservation counts the stores the rooms record and the stores D1 lists together, each name once. The ledger reserves nothing until a list has arrived as well as a whole walk, and a pass whose list the ledger didn't take keeps its walk from being counted, as a store it couldn't note does. A ledger note that fails during a walk leaves that walk uncounted, now tested.
- **F-2: one room that never answers.** It keeps the first counted walk from completing, so every reservation answers `stores_uncounted` and every make waits. Accepted: that fails closed. Operators see `store_walk_unwhole` from the third such walk and fix the room's cause, never the ledger's record. The runbook is in [docs/staging.md](../staging.md#switching-release-off-for-the-deployment) and [MANAGED-SERVICES.md](MANAGED-SERVICES.md) section 6.
- **F-5: a finding for a service database.** A service database whose deletion has decided nothing twelve times in a row is told to operators as `service_delete_failing`, by its name, with `held` or `unconfirmed`, as `store_delete_failing` tells a store's. A delete stopped because D1 describes the recorded ID under another name is such a try. It is a new code in `listTakedownFindings`' contract, so the PR that adds it is a contracts PR. The store's path already reaches operators through `store_delete_failing`, now tested.
- **F-10: yes.** `deleteAppService` is allowed while Ship is off, as a removal under [ruling 36](#ruling-36), so an existing-repository room can delete a service added before Ship was locked off. Who may is unchanged: the room's owner and human admins, as people. Adding, renaming, disconnecting and reconnecting are still refused `ship_off`.

### Ruling 118

2026-12-15, [CONFIGURED-MODEL.md section 9](CONFIGURED-MODEL.md#9-questions-with-recommended-answers) (PR 1271), architect, under the owner's delegation. All six recommendations are accepted as written:

1. **How it's reported.** Runner reports it automatically from `policy.json`, at `run` start and when the adapter changes: the adapter's provider and its profile's model name only. Nothing reported shows "Not reported". No owner opt-in.
2. **Who may report.** Only the agent's own proven Runner pairing, checked in Rust against the agent's pairing now, as `attach_work_log`'s observed part is ([ruling 104](#ruling-104), [ruling 107](#ruling-107)). An MCP-only agent shows "Not reported".
3. **Version.** Runner sends none. The Sheet shows "version not reported".
4. **List rows.** Not in the Agents list yet. The Sheet comes first; showing it to non-admin members of the organization needs its own ruling.
5. **Multiple models.** One model per agent. "Multiple" and "Routed" wait for a reporter that has them.
6. **Stale.** After 30 days without a report, the Sheet adds "may be out of date". Age never turns a record into "Not reported".

Nothing else in the document is approved by this ruling: its build slices stay **Proposed** until each is built and reviewed, and the feature stays off until the security review in its section 10.

### Ruling 119

2026-12-16, [CONFIGURED-MODEL.md](CONFIGURED-MODEL.md), architect, on [the configured model security review](../security/configured-model-review.md) (PR 1288), which found no High or Medium. Each low is fixed, accepted or reworded as below, then the gateway's `RUNNER_CONFIGURED_MODEL` goes on for staging only, exactly `"true"` under `env.staging` in `apps/gateway/wrangler.jsonc`, as [ruling 86](#ruling-86) and [ruling 113](#ruling-113) did for Runner's other switches. The top level and every other environment stay unset, and production stays off until it gets its own yes.

- **L-2, fixed before the switch.** An unreadable stored configured-model row never fails `getAgent` or the agent's own `get_identity` (`GET /v1/me`), which Runner reads to start. The field is left out, which the web shows as "Couldn't load", never "Not reported", and the `Principal` logs the agent's ID and the code `configured_model.unreadable` only: fail-soft, as [ruling 98](#ruling-98) chose for a corrupt `runner_rules` row on `getTask`. A report treats such a row as no prior and replaces it, so the agent's own Runner repairs it, and an empty report clears it.
- **L-1, accepted.** A record stored while the switch was on stays readable by the same readers, the agent and its organization's admins, after the switch goes off, until a disconnect or the next report. Nothing widens. The rollback in [docs/staging.md](../staging.md) says so.
- **L-3, reworded.** "A shown record never outlives its source" covers only the API's pairing state, as the agent's `Principal` holds it. A gateway key revoke or `forget` leaves the last report shown with its time until a disconnect or the next report. [CONFIGURED-MODEL.md](CONFIGURED-MODEL.md) sections 6 and 8 say so.
- **I-2.** The spec names `get_identity` (`GET /v1/me`) as the read that carries the record to the agent itself.
- **I-3.** The Sheet's "Not reported" line for a paired agent says its Runner reports one when its first run starts after pairing with this feature on. The demo changes first, in the same PR as the web.

### Ruling 120

2026-12-16, architect, on the [M4 plan](../m4-plan.md#owed-before-production)'s owed item "Retention and a total cap for the `Moderation` object's reports and operator actions" (step 10's deeper review, L5). Reports and operator-action rows are kept 400 days after they close, and each table is capped at 10,000 rows. Pruning removes the oldest closed rows first. An open report is never pruned, even past the cap, and operator actions tied to an open report are kept. Pruning runs where the release-read budget already prunes its old reservations, the same trigger, a bounded batch per run. Logs carry counts and codes only. The decision of what to prune is pure, in `podster_core::moderation_retention`.

As built:

- **Closed, for a room's report:** a report has no state of its own, so it is closed once an operator's action on it (suspend or lift the room by report) has ended `done`, at the latest such action's end. A report no operator acted on, or acted on only with a refusal or a lost outcome, stays open.
- **An app's report** is never named by an operator action, so it stays open and is never pruned. Until reports get a way to close (such as an operator's "close report", which would be a contract change), app reports and unacted room reports are kept with no limit beyond each person's 10 reports a day, as before.
- **Closed, for an operator action:** it has ended, whatever its outcome. A `pending` action, whose outcome was lost, is open. An action that names a report is kept as long as that report is, so a report's closing is never pruned before the report.
- One pass removes at most 100 rows from each table, reports first, and a pass that fails is logged by its code and never fails the reservation that ran it. A release reservation is the only trigger, so nothing is pruned while no release reserves reads.

Addendum, 2026-12-16, architect, after the review of PR 1296:

- **Cap order.** For operator actions, how far over the cap the table is counts only the actions a pass may ever remove. Actions tied to a report still kept are never candidates, so they are left out of the count, and the oldest closed candidates go first without pushing recent actions out early.
- **Payout and person records are never pruned.** Operator actions with `subject_kind = 'person'`, the payout-flag records the payouts code keeps "never lost", are excluded from pruning by age and by the cap, and from the count the cap is measured against.
- **Cap pressure is logged.** The success log adds, for each table, a count of the rows pruned while still inside their 400 days. Counts only.
- **Throttle.** A pass runs only when at least an hour has passed since the last one, tracked in memory on the object, so a restart just runs one pass sooner. A pass still runs only after a successful reservation.
- **Seq reuse.** `operator_action` has no `AUTOINCREMENT`, so the seq of a pruned newest row may be reused. Not changed, since that would need a migration.
- **Closed means the latest done action.** A room's report is closed at its latest by-report action that ended `done`, whatever non-done actions came after it.
- **A report pruned mid-action.** A report pruned between `/report-room` and `/action-begin` leaves a report-kind action naming no report. That is harmless, and the action is prunable once it has ended.

Since [ruling 125](#ruling-125), reports close without action too, and app reports prune once closed.

### Ruling 121

2026-12-16, [WORKER-VERSION-RECONCILE.md](WORKER-VERSION-RECONCILE.md) (PR 1297), architect, under the owner's delegation, on the M6 security review's F-3 (threat T22). The four recommended answers in its section 5 are accepted as written:

1. **Where the expected versions live.** In `CONTENT_WORKER_VERSIONS`, a secret on the API Worker that the owner sets from the line `scripts/deploy-content --deploy` prints. No table, route or screen writes it.
2. **Which token reads.** A new read-only `CONTENT_VERSIONS_TOKEN` on the second account, with Workers Scripts Read alone, distinct from the other second-account tokens. One equal to any of them is no token, and the check says `missing`.
3. **When it runs and tells.** Every 5 minutes, whether or not a content provider is configured. `worker_version_differs` is told on the first pass that reads a difference, and `worker_version_unread` on each failing pass, cleared by the next good read. No counter.
4. **Is a finding enough.** Yes, for now. A pushed operator email when `worker_version_differs` first appears is owed before production, as its own slice.

The check is off unless `CONTENT_VERSION_CHECK` is exactly `true`, which no environment sets. Switching it on, making the token and setting the record are the owner's, after the security review the design names.

### Ruling 122

2026-12-17, [A2A-TOKEN-ROTATION.md](A2A-TOKEN-ROTATION.md) (PR 1299), architect, under the owner's delegation, on [ADR 0007](../adr/0007-a2a.md)'s owed "rotation path that keeps sends working while both are valid". The four recommended answers in its section 5 are accepted as written:

1. **Overlap length.** A fixed 7 days, a Rust constant (`NEXT_TOKEN_OVERLAP_MS` in `crates/egress`). No per-endpoint figure.
2. **Expiry.** A staged next token not promoted within the window is dropped, and the current one stays. It never takes over by expiry.
3. **Who may rotate.** The same people who may set the endpoint today: the agent through its recorded linker, and the admins of its organization, decided by the Principal from current state in the transaction that writes.
4. **The signing secret.** Its overlap is a later slice, not this one.

Neither token is ever returned. The rotation's audit is ID-only, in the Principal's `a2a_token_audit`, and no room event is added.

### Ruling 123

2026-12-17, [OPERATOR-ALERTS.md](OPERATOR-ALERTS.md), architect, on its four questions (PR 1301). All four as recommended, with Q2 narrowed:

- **Q1, yes.** The API decides, in pure core (`podster_core::operator_alert`), and keeps an outbox in the same transaction as `reconcile::record`. The gateway pulls through `claimOperatorAlerts` and `ackOperatorAlerts` under its own `operator_alerts` service assertion, and sends. The operators are read from `OPERATORS` in Rust at claim time; the gateway never decides who is one.
- **Q2, yes to a separate sender, from configuration.** The address is the gateway's `OPERATOR_ALERTS_FROM`, unset by default. Creating and allowing `alerts@podster.dev` in Cloudflare Email Service, and adding it to the `EMAIL` binding's allowed senders, is the owner's cloud change. With no sender configured the gateway sends nothing, and the API records `operator_alerts_failing` with `no_sender`.
- **Q3, yes.** Name-like subjects (hostnames, labels, keys, script names) appear in an email as `ref:` and the first 12 hex characters of their SHA-256. IDs and fixed names appear as they are.
- **Q4, yes.** The findings open when the switch first goes on, or after a sweep gap of over an hour, are recorded silently, and one summary is sent with counts by code.

`OPERATOR_ALERTS` stays unset everywhere, on the API and the gateway. Switching it on anywhere is the owner's, after a security review.

Addendum, 2026-12-18, architect, after the review of PR 1303 (no must-fix):

- **Starvation.** After six failed sends of an alert to one operator, that operator's share of it counts as given up, and `operator_alerts_failing` is recorded with the code-only detail `operator_gave_up`. The claim takes alerts tried fewer times first, so one stuck operator's backlog never blocks newer alerts for the others.
- **Reset.** The failing count and finding reset only when a run actually emailed someone. The ack carries `sent`, and a done-mark for an operator with no verified address isn't a send.
- **Counters.** The deployment's daily slot is taken before the operator's. A slot taken for an email that isn't sent is given back. A counter error still refuses.
- **Claim failures.** A failed claim is acked with `claim_failed`, which counts toward `operator_alerts_failing`. If that ack fails too, it is only logged.
- **Not done:** a replay record for the assertion's `jti`, as for the pairing sweep's.

Addendum 2, 2026-12-18, architect, after the delta review of PR 1303 (no must-fix): Rust checks what an ack claims rather than trusting it. An ack's `done` or `failed` entry counts only while that operator holds a live lease on the row from a claim and doesn't already have it, and counting it spends the lease, so a replayed ack finds nothing. Seqs and operators named twice count once. A non-empty `failed` never resets the failing state, and `sent` is capped at the operators whose rows the ack settled. `giveBack` works only on `operator-alert:` counters. A give-back after the day rolls over can let one extra email past a daily cap, which is accepted. The claim orders by tier, then tries, then seq.

### Ruling 124

2026-12-18, [A2A-SECRET-ROTATION.md](A2A-SECRET-ROTATION.md) (PR 1302), architect, under the owner's delegation, on the follow-up ruling 122 question 4 deferred. The four recommended answers in its section 4 are accepted:

1. **Option (b).** A staged, sealed next signing secret. The current one keeps signing; a 401 or 403 is re-signed under the staged one and resent once, and a 2xx to that promotes it in the Principal's transaction. It reuses ruling 122's resend, claim, report and audit. Explicit `promote` and `withdraw` too.
2. **One staged rotation at a time.** Staging a secret while a token is staged, or the reverse, is `409 rotation_pending`.
3. **Keep the nudge opt-in on a proved rotation.** A nudge endpoint's staged secret is promoted only by a proof under it, which keeps the owner's opt-in. This narrows ADR 0007's "any new signing secret clears the proof and the opt-in" to immediate rotations, new registrations and a staged secret promoted by hand.
4. **Overlap length.** The same 7 days, the shared constant renamed `NEXT_CREDENTIAL_OVERLAP_MS` in `crates/egress`.

The new secret is shown once, when it's staged, and never again. The audit is ID-only, in the existing `a2a_token_audit`, and no room event is added. The pure decisions are in `crates/egress`.

### Ruling 125

2026-12-18, [MODERATION-CLOSE-REPORT.md](MODERATION-CLOSE-REPORT.md) (PR 1304), architect, under the owner's delegation, on [ruling 120](#ruling-120)'s owed way for reports to close. The four recommended answers in its section 4 are accepted as written:

1. **App reports close too.** `closeReport` closes a room's report or an app's, and the retention pass gains the `app_report` table.
2. **No reopen.** A person can file again, and an operator can still act by report on a closed room report.
3. **No bulk close, for now.** One report per request.
4. **A demo screen first.** The operator Reports screen with "Close without action" is added to `apps/demo` first (PR 1305, spec-reviewed clean), built in parallel with the server and contract, which merge first.

Clarification, part of this ruling: the report list shows only when a report closed and how, `close` or `action`. It never shows the operator's ID or the close reason; those stay in the `operator_action` audit row.

Addendum, 2026-12-18, architect, after the review of PR 1307 (no must-fix):

- **App reports now prune once closed.** This supersedes [ruling 120](#ruling-120)'s "app reports are never pruned": a closed app report is kept 400 days after it closed and is subject to the 10,000-row cap, as a room's report is.
- **Accepted: the cap can prune recent closed app reports.** If `app_report` goes past 10,000 rows, the cap may prune closed app reports still inside their 400 days, which gives a reporter back a daily slot. Room reports already behave this way.
- **Accepted: a retry after pruning files anew.** A `createAppReport` retry sent after its row was pruned files a new report.
- **Accepted: seq reuse.** A report's seq can be reused after the cap prunes the newest one.

### Ruling 126

2026-12-18, M7 review F-13 (PR 1310), architect, under the owner's delegation, after its security review (no must-fix). The room read's `setup` (issue 523, the architect's ruling of 2026-11-22, [ACCESS-CONTROL.md](ACCESS-CONTROL.md)) also carries `grants`: the agent's own merge and deploy grants that count now, as action names only, with no grant ID, giver or expiry. Rust decides it from the room's current rows by the same check a use runs. `merge` is listed only while managed repositories are on, and `deploy` while release is switched on, whatever the managed switch, since the release routes don't follow it. It is sent only when it isn't empty, so a published Runner that refuses an unknown key keeps working wherever its agent holds neither; left out means none held or not known. It exposes nothing new: grant events naming the agent as their subject are already in its activity (`podster_policy::can_see_event`). Runner only says it (Runner never merges or deploys), and from this change on ignores `setup` keys it doesn't know while still checking the ones it knows.

### Ruling 127

2026-12-18, M7 review F-15, architect, under the owner's delegation. Accepted, as M2's wake was: R-16's rebinding clause on Podster's side rests on Cloudflare's egress not reaching private addresses. `check_wake_url` (`crates/egress`) decides by name, when a wake URL is set and again before each send, and refuses IP literals and names that aren't public. No staging test of a name resolving to a private address is owed. Runner's own egress proxy is unchanged: it still checks every resolved address.

### Ruling 128

2026-12-18, M7 review F-14, architect, under the owner's delegation. Accepted, with the 303 as the fix, as the review offers. The approval code appears only in the claim link's first request URL. That request moves it into an HttpOnly `__Host-` cookie and redirects with `Referrer-Policy: no-referrer`, and Podster's logs carry IDs only. Moving the code into a fragment would take two hosts (the gateway and the application host) plus a contract change, for little gain. It can be reopened if a log outside Podster's control is found recording that URL.

### Ruling 129

2026-12-18, M7 review F-10, architect, under the owner's delegation. Runner's diagnostics file (`logs/errors.jsonl`) is the owner's local support file, not a log under decision 29's condition 5. It stays on the owner's machine, and Runner never uploads it. It must still carry no tokens, keys or provider credentials, and the review's existing checks on that stay.

### Ruling 130

2026-12-18, [AGENT-TOKEN-RULESETS.md](AGENT-TOKEN-RULESETS.md) (PR 1314), architect, under the owner's delegation, on M7 review F-6 (S-21). The design is accepted. The three rulesets are `podster-branches`, `podster-tasks` and `podster-tags`, added at provisioning and by an additive backfill gated on `repo_link.branch_rules_at`. On its four questions:

1. **The tag ruleset has no bypass actor.**
2. **Releases that rulesets can't block are accepted and recorded:** draft releases, and releases on tags a working copy already carries. They're named in the doc's known limits.
3. **The link stays `ready` while adding the rulesets keeps failing.** After 3 failures, an operator alert fires as a new finding code, which feeds the operator alerts of [ruling 123](#ruling-123). The cutoff for degrading is "before production": the production gate requires every managed repository's `branch_rules_at` to be set. No calendar date for now.
4. **Fast-forwards on another task's branch are accepted,** because the merge job merges only the reviewed commit.

Also required: the readiness read-back's 5-ruleset limit is raised, and a longer list fails closed instead of being cut off. Spikes S1 to S3, and the check that `~ALL` works for a tag target, need real GitHub App tokens on `podsterdev` repositories. They are owner items before the build starts: they need the owner's go-ahead or the owner running them. The M7 review's F-6 reference to `repository.ts:495-520` is stale; Runner's push is now at `apps/runner/src/core/repository.ts:542`.

### Ruling 131

2026-12-19, [RUNNER-ROOM-CONTENT-EGRESS.md](RUNNER-ROOM-CONTENT-EGRESS.md) (PR 1316), architect, under the owner's delegation, on M7 review F-18. The four recommended answers in its section 4 are accepted as written:

1. **The trigger is any of three.** An unattended run in a room that lists `shell` and at least one `network` host needs the shell-and-network acknowledgement when any of these holds: the room's repository isn't read as public, the run's provenance says the room is private, or the run's facts carry `references: true`.
2. **There is one acknowledgement.** It is F-5's: the same `podster trust <room> --network` command, the same word, the same `shell-network.json` and the same record shape, binding and lapse. Only its wording widens.
3. **The trust statement moves to version 3.** Point 3 is rewritten to name all three conditions. Every trust acceptance and every network acknowledgement lapses once.
4. **The mid-run residual is accepted.** After a room flips to private mid-run, there is a window of up to one check-in (at most 60 s) before the run stops. Within that window, reference reads come under Rust's scope for the current state.

Runner test.39 ships trust statement v2, so pilot owners re-accept once for v2 and again for v3. That is accepted, because Runner is still a test pre-release. This is Runner only: no contract or migration change. A separate builder builds it.

### Ruling 132

2026-12-29, [TASK-UNASSIGN.md](TASK-UNASSIGN.md), architect, under the owner's delegation. All seven recommendations in its section 10 are accepted as written: a separate `unassignTask` command; requester or human owner/admin, not Coordinators as such; people only from `accepted`; `payment_locked` while the payee is locked; A2A `CancelTask` on unassign; no reason; never from `submitted`. Not built; Runner's poller timing and the payer's funding-notice recheck stay unverified, for the build to settle.

As built (2026-12-29): built in PRs 1417, 1421, 1422 and 1424, as accepted. Both unverified items are verified: the funding-notice recheck and the queued A2A offer by API tests, and Runner's timing by Runner tests (a take-back mid-run stops at the next check-in; `task.unassigned` never counts as an attempt or starts a run). See TASK-UNASSIGN.md sections 6 and 12. Staging, 2026-12-29: PR 1419 passed 18, failed 1 and left 1 not run (the "moved on" wording, fixed by PR 1421). PR 1429 passed 11, failed 1 and left 1 not run (RQ-01b, a script miss). PR 1443 reran RQ-01 and passed 2 of 2. `payment_locked` (PT-01) is still not run on staging.

### Ruling 133

2026-12-30, [APP-ENV.md](APP-ENV.md) "Before secrets" item 2 (question Q-B of the 2026-12-30 planning note), architect, under the owner's delegation. **Option B1: plain-value hashes stay unkeyed, and a secret is never hashed.**

1. **Plain values stay unkeyed for good.** A release records each plain value as `podster_core::app_env::value_hash`, the unkeyed SHA-256 salted by the release's ID, as before. Plain values are read by the room's people anyway.
2. **A secret is recorded by name, kind and the set's write version, never a hash.** A release's record of a secret is `{ name, kind: "secret", written }`, where `written` is the set's version at the secret's last write. The set's version only rises, so it never repeats, unlike a row's change number.
3. **Nothing that compares a release's record depends on the key.** The approval's diff, the rollback dialog's compare and the reconcile's rule 3(b) all work with `APP_ENV_KEY` missing, malformed or rotated. A replaced secret shows as changed, a switch rollback is refused once a secret its release was given has been replaced or removed, and a `secret_text` binding is the app's own only when its release recorded that name as a secret.
4. **Subkeys are derived with HKDF-SHA256 from `APP_ENV_KEY`**, with an empty salt and one label per use: `podster-app-env/seal/1` (AES-256-GCM sealing), `podster-app-env/fingerprint/1` (the idempotency fingerprint's HMAC, PR 1445's `fingerprint_digest`) and `podster-app-env/key-id/1` (the key ID, first 8 bytes).
5. **With no key, a secret set is refused 503 `secret_storage_unavailable` before `command_checked`, and nothing is stored** (PR 1445's hard rule), not even the idempotency record. A release in a room with secrets waits with that code. Plain variables are unaffected.

Rejected: B2 (a hash version per entry, HMAC for new releases), because every comparer would need the key and a missing or rotated key would turn healthy scripts into `EnvChanged` findings that count toward the suspension ceiling; B3 (treat pre-key releases as changed), because it breaks the switch rollback; B4 (read both, then drop unkeyed), because it is B2 with an end date.

As built (2026-12-30): slice 5a to 5c (contracts, core and API, one PR; `feat/app-env-secrets-api`), failing closed with no key. Room migration 0134 adds `app_env_sealed`. Nothing on staging changes until the owner sets `APP_ENV_KEY`, except that a secret set answers 503 `secret_storage_unavailable` instead of 409 `env_secrets_not_available`.
