# Release branches and stale releases

Status: the owner accepted this design's recommendations on 2026-12-03. **R2 (section 8) is built**: the tables, the name rule and the branch fields of `getReleaseConfig`. **R3a (section 8) is accepted and built** (PR 880): the room's record of the Release branch's moves and the "not the head" block from it, failing closed where the record can't be sure of the order. **R3's server half is built** (issue 835, slice R3; see the R3 row in section 8), and **R5's server half** (promotion; see the R5 row): GitHub's head read and compare at a request, an approval and commit live, `release_would_discard_live`, and `getReleaseCandidate`. Everything else is still to be built per the plan in [section 8](#8-build-order). Written 2026-12-02, for [issue 835](https://github.com/thachp/podster/issues/835), "configure preview and release branches and block stale releases". It changes the M6 release path ([ADR 0010](../adr/0010-release-and-the-content-domain.md), [Release policies](RELEASE-POLICIES.md)) and the M8 preview path ([the M8 preview plan](../m8-preview-plan.md)), and it touches [ADR 0009](../adr/0009-managed-repositories.md)'s rulesets. The owner's choices are in [section 7](#7-questions-for-the-owner), each with the recommendation that was accepted. **No new GitHub App permission is needed** for managed repositories ([section 5](#5-github-reads-writes-and-app-permissions)), but changing what the rulesets cover is a change to a security control.

Citations are `file:line` on `main` at `cf016bf9` or a later `origin/main` read on 2026-12-02. "Read" means GitHub's documentation says it. Nothing here was run against GitHub until [spike R1](../spikes/release-branches-r1.md) (2026-12-03), whose outcome is in [section 5](#5-github-reads-writes-and-app-permissions).

## Contents

1. [What stands today, and the problem](#1-what-stands-today-and-the-problem)
2. [What's configurable](#2-whats-configurable)
3. [Candidates, and what "stale" means](#3-candidates-and-what-stale-means)
4. [Data, routes, contracts and migrations](#4-data-routes-contracts-and-migrations)
5. [GitHub reads, writes and App permissions](#5-github-reads-writes-and-app-permissions)
6. [Existing-repository rooms and managed rooms](#6-existing-repository-rooms-and-managed-rooms)
7. [Questions for the owner](#7-questions-for-the-owner)
8. [Build order](#8-build-order)
9. [What this design checked, and what it didn't](#9-what-this-design-checked-and-what-it-didnt)

## 1. What stands today, and the problem

- **A release names a task's merged commit.** `requestRelease` takes a task and a commit, and `releasable_commit` accepts exactly the commit Podster's own merge put on the room's repository's **default branch** and confirmed there, for a completed task (`crates/core/src/release.rs:159-184`; `crates/core/src/release_request.rs`). Nothing asks whether that commit is still the newest one.
- **So an older merge can still be released.** Spanish merges as commit S, then Khmer as K, whose history holds S. A release of S is accepted today. If K is live, S replaces it and Khmer disappears for customers. If nothing newer is live, S still omits Khmer without saying so.
- **Previews are the same.** A preview is "make this task's merged commit the preview" (`POST /v1/workspaces/{ws}/tasks/{t}/preview`), and a production release made from a preview (`from_preview`) carries the preview's commit (M8 plan, 4.3). A preview of S that passed review can be published after K merged.
- **There's one branch.** Podster's merge job merges only pull requests whose base is the default branch (ADR 0009, "The merge path", step 2), and ADR 0009's two rulesets cover only `~DEFAULT_BRANCH` (`crates/core/src/provisioning.rs:12`, `:821`, `:962`). Every other branch is writable by any agent token (S-21 in `docs/m7-plan.md:311`, owed before production).
- **What helps already:**
  - Under the rulesets, only the merge App moves the default branch, and only to a commit it marked (ADR 0009, verified on the paths tried). So the room's own merge records already know which commit should be the branch's head. A GitHub read confirms it.
  - The release App already compares two commits for a preview's merge checks (`apps/api/src/github/release_read.rs:490-515`, `crates/core/src/preview_merges.rs`) with Contents read.
  - Approval is bound to a build ID, and the job recomputes it before going live (M8 plan, 4.3).
  - A failed release leaves the current one live (decision 203), and rollback is its own person-only action with its own record (`crates/core/src/release_rollback.rs`).
  - Changing the room's release configuration raises its version, and every pass of the job refuses a release asked under an older one, `release_config_changed` (`crates/core/src/release.rs:1614`).

## 2. What's configurable

**Proposed.** Two settings on the room's release configuration, under **Ship → Settings**.

| Setting | What it means | Default |
| --- | --- | --- |
| **Preview branch** | The branch Podster merges task pull requests into, and where a preview's commit must come from | The repository's default branch, as recorded in `repo_link.default_branch` |
| **Release branch** | The branch whose head is the only normal release candidate | The Preview branch |

- **Today's behaviour is the default.** With both on the default branch, nothing about merging changes. Only the staleness rule in [section 3](#3-candidates-and-what-stale-means) is new, and it applies to every room, existing ones included: it's the fix the issue asks for, not an option ([question 3](#7-questions-for-the-owner)).
- **A separate Release branch is optional.** When it differs from the Preview branch, code reaches it only by a **promotion**: Podster's merge App merges the Preview branch's head into the Release branch, through a pull request it opens itself ([section 3.4](#34-promotion-separate-release-branch)). Nothing else writes it.
- **A Preview branch other than the default branch is a second phase** ([question 2](#7-questions-for-the-owner)). It needs `merge_task`'s base check, Runner's base branch and the rulesets to follow it. Phase one shows the Preview branch as the default branch and doesn't offer to change it.
- **Who may set them:** the room's owner or one of its admins, as a person, while that authority holds; **never an agent**. That's exactly who may set release configuration today (`authorize_release_config`, `crates/policy/src/release.rs:259-283`; decision 215). A DevOps role may propose, as [PRODUCT.md](PRODUCT.md#review-merge-and-optional-cloudflare-deployment) says, but the setting is a person's.
- **Where:** a room with release on and a ready managed repository. In a room on an existing repository, release is off ([section 6](#6-existing-repository-rooms-and-managed-rooms)), and so are these settings.
- **Names.** A branch name is validated in `crates/core` as a git ref component Podster accepts: 1 to 100 bytes of `[A-Za-z0-9._/-]`, not starting with `-`, `/` or `.`, no `..`, `//` or `@{`, no part starting with `.` or ending in `.lock`, no trailing `/` or `.`, and not `HEAD`. `podster` itself and every name under `podster/` are refused, in any case (`Podster/x` and `PODSTER` too): Runner's task branches live there (`podster/<task_id>`), and git can't hold a branch `podster` beside them. Only the whole first part counts, so `podsterx`, `podster-site` and `team/podster` are ordinary names. The name itself is stored exactly as given, never folded (`validate_branch_name`, `crates/core/src/release_branches.rs`; noted 2026-12-13). Both refusals answer `invalid_argument`. `openapi.yaml` gives `release_branch` the same rule as a pattern, and `packages/contracts/check.mjs` holds it to core's own test cases. A name is stored for display and for GitHub calls. **It never goes in an event, a log or an agent-readable answer,** as ADR 0009 already rules for branch names.
- **Changing a setting** raises the configuration version in the same transaction. So every release awaiting approval, queued or uploading under the old version ends `release_config_changed` on its next pass, as any configuration change ends it today. **What's live stays live.** A change never unpublishes, and the next release must contain the live one ([3.2](#32-the-two-blocks)), so moving the Release branch can't quietly drop what customers have.
- **Setting a separate Release branch** is a job, not one write, because the branch needs protecting and creating first ([3.4](#34-promotion-separate-release-branch)). The setting reads **Setting up** until the job reads it back, then **Ready**. Until then the Release branch is still the old one.
- **Going back to the same branch** is allowed once the separate branch's setup has finished, **Ready** or **Couldn't set up**. While a setup is still running, any branch change, going back included, is refused `branch_setup_in_flight` (the review of PR 922; the demo offers "Release from `main` again…" only then). The separate branch is left on GitHub, still protected, and Podster stops releasing from it.

## 3. Candidates, and what "stale" means

### 3.1 The candidate

**Proposed.** A normal production release is of **the Release branch's head** at the moment the candidate is chosen. A person no longer picks a task's commit for it.

- **The candidate must be a commit Podster put there.** On the same-branch default, that's the merge commit of a task Podster merged and confirmed (`releasable_commit` as today). On a separate Release branch, it's the merge commit of a promotion Podster made and confirmed ([3.4](#34-promotion-separate-release-branch)). A head Podster has no record of, such as an initial commit or something written around the rulesets, is never a candidate: `release_branch_unexpected`, and the room's managers and the operators are told, as ADR 0009's drift is.
- **The room knows the expected head from its own rows:** the newest merge or promotion it confirmed on that branch. **GitHub is read to confirm it,** with the release App's token ([section 5](#5-github-reads-writes-and-app-permissions)). If GitHub's head isn't the expected one, nothing is released, and the reason is `release_branch_unexpected`. If GitHub can't be read, nothing is released, and the reason is `release_branch_unverified`.
- **A request carries the head the person saw.** The request names `{ candidate: "release_branch_head", expected_sha }`. The API reads the head itself and refuses `release_candidate_stale` (409) if it isn't `expected_sha`. The sha comes from the room's read (4.2), never from the caller alone.
- **Requests that still name a task** (`task_id` and `commit_sha`, as today, an agent's `deploy_release` among them) are accepted only when that task's merged commit **is** the candidate. Otherwise they're refused `release_candidate_stale`, and the answer names the candidate's commit so the asker can try again. So an agent can still ask, for the current head only.
- **Built (issue 951):** a `release_candidate_stale` answer also says why, as `details.reason`: `newer_build`, `not_promoted` (a separate Release branch releases, and the commit is a merge confirmed on the Preview branch that neither the branch's start nor a merged promotion has carried there) or `head_unknown` (no head recorded, so no `candidate_sha`). A task whose merge Podster asked for and hasn't confirmed yet (`requested` or `outcome_unknown`, as just after an approval with "Merge when approved" on) is refused `merge_not_confirmed` instead of `commit_not_releasable`, and writes nothing; once the job confirms the merge, the same transaction records its move, so it is the candidate at once on the same branch. Previews record no move, so a preview never changes the candidate.
- **From a preview** (`from_preview`), the preview's commit must be the candidate. A preview of an older commit, or one built from the Preview branch before a promotion, is refused `release_candidate_stale`. If the commit and the build ID match, the tested build is reused (M8 plan, 4.3). If a promotion made a new sha, that sha has no preview yet: the person makes a new preview of it, or releases without one, as today ([question 5](#7-questions-for-the-owner)).

### 3.2 The two blocks

A release is **stale**, and is refused, when either holds:

1. **Not the head.** The candidate isn't the Release branch's head now. Code: `release_candidate_stale`. This covers "an older commit is still on the branch but omits later work", and "the branch moved between approval and publish".
2. **It would discard the live release's history.** The candidate's history doesn't contain the live release's commit: GitHub's `compare/{live}...{candidate}` isn't `ahead` or `identical`. Code: `release_would_discard_live`. After a configuration change or a hand-made repair, the head can be a commit that doesn't descend from what's live; this stops it.

**Rollback is the one exception.** It's already its own action, by a person only, approved like any release, and its record names the release it goes back to (decision 203). It skips both blocks by design, and the screen says it's going back. Nothing else may skip them.

### 3.3 When each block is checked

| When | Not the head | Would discard live | If GitHub can't be read |
| --- | --- | --- | --- |
| **Request** (`requestRelease`) | Room rows, then GitHub's head | Room rows (live commit is known), then one compare | `release_branch_unverified` (503), nothing written |
| **Approval** (`approveRelease`) | Again | Again only if a different release went live since the request | `standing_unknown` (503), nothing written, as today |
| **Each pass of the job** (`release_recheck`) | Room rows only: has a newer merge or promotion been recorded on the branch? No GitHub call | Room rows | n/a |
| **Commit live, between stage and confirm** (`release_commit`) | **GitHub's head, read as one of the confirm's outside reads**, within `MAX_READ_AGE_MS` | Room rows, and the compare from the request if the live release hasn't changed; otherwise one compare | Decide nothing, the stage stays unserved, and the command is asked again; at the upload's hour the release ends `release_branch_unverified` |

At the request, each block is a refusal (409) and nothing is written. **At the approval, as built** (slice R3), a block isn't a refusal of the call: as for every other fact an approval reads and finds failing, the approval answers 200 with the release ended `failed` and the block's code (`release_candidate_stale`, `release_branch_unexpected` or `release_would_discard_live`), as the job would end it. Nothing is published either way, and Ship treats both forms alike. The R6 run on staging saw exactly this ([its report](../835-r6-staging-report.md)). The job's rows-only recheck also runs before a release takes one of the room's hourly upload slots, or waits for one, so a release a newer move made stale ends then and spends no slot (R3–R6 follow-ups).

- **Why the rows are enough between GitHub reads.** Under the rulesets, only Podster moves the branch, and every move is a merge or promotion the room records. So a recorded move after the request makes the candidate stale at once, and the job ends it `release_candidate_stale` without asking GitHub. The GitHub reads at the request and at commit live are there for what the rows can't see: a write around the rules.
- **The remaining window** is between the confirm's GitHub read and the confirm itself, at most `MAX_READ_AGE_MS` (5 seconds). A Podster merge in that window can't be helped by any read, and the result is a release one merge behind, not a loss: the candidate still contains what was live, and the next release contains both. This is the same accepted window as the confirm's other outside reads (the architect's ruling of 2026-11-13, in `apps/api/src/workspace/release_commit.rs`).
- **The current version keeps serving** through every refusal. A stale release ends `failed` with its reason, its hosts set back if it had been staged, exactly as any failed release (decision 203). Nothing new is needed for that.

### 3.4 Promotion (separate Release branch)

**Proposed,** for rooms whose Release branch differs from their Preview branch.

- **Setup**, a job run when the setting is saved:
  1. The provisioning App adds `refs/heads/<release>` to both of ADR 0009's rulesets' `include` lists, beside `~DEFAULT_BRANCH`, and adds a `creation` rule for it to the update ruleset, so only the merge App can make it. **This is a change to a security control,** and ADR 0009's provisioning writes rulesets only before any exist ([question 1](#7-questions-for-the-owner)).
  2. The readiness read-back accepts exactly that: both rulesets active, each covering the default branch and the Release branch and nothing else. Any other difference degrades the link, as today.
  3. If the branch **doesn't exist**, the merge App creates it at the Preview branch's current head, which is a commit Podster merged and confirmed. If it **already exists**, the setting is refused `release_branch_exists`: an agent token could have made it with anything in it (S-21), so Podster doesn't adopt it ([question 4](#7-questions-for-the-owner)).
  4. The room records the branch's starting commit as its first promotion, so the rows know its head.
- **A promotion** is a person's command, `promoteRelease`, naming the Preview branch head they saw (`expected_sha`). The job:
  1. rechecks authority in the room, and that the Preview branch's head is still `expected_sha` (`promotion_source_moved` otherwise);
  2. opens a pull request with the merge App, base the Release branch, head the Preview branch, in the room's own repository;
  3. marks `expected_sha` with the `podster/review` status, merges with `sha: expected_sha` and the `merge` method, and confirms the Release branch's head is a merge commit whose second parent is `expected_sha`. This is `merge_task`'s order (ADR 0009, "The merge path"), with its outcome-unknown handling reused.
  4. records the promotion: its merge sha, now the Release branch's expected head.
- **A promotion always makes a new sha,** because GitHub's merge of a pull request with the `merge` method makes a merge commit. So **a preview of the Preview branch's head can never be published as is** once the branches differ. The Ship panel offers **Preview the release candidate**, which previews the promotion's sha, and approval is fresh. That matches the issue: "If merging into the Release branch produced a new SHA, create a new candidate preview and require fresh approval."
- **Who may promote:** the same people who may approve a release: the room's owner or an admin, as a person; never an agent ([question 6](#7-questions-for-the-owner)). A promotion publishes nothing. The release still needs its request and approval.
- **Considered and not proposed:** fast-forwarding the Release branch to the Preview branch's head, so the sha and the preview could be reused. It needs the review ruleset off the Release branch and a bypass for the merge App's direct ref update, so a bug in Podster's merge job could put any commit there. The rulesets' guarantee is worth more than a reused preview.

### 3.5 What the person sees

The Ship panel shows **the source branch and exact commit** on the production card, the preview card and the approval dialog: "From `release` at `a1b2c3d`". The demo doesn't have this yet, so the screens below are mocked in `apps/demo` first, by whoever owns it; this design doesn't change the demo.

- **Release card, ready:** "Release `release` at `a1b2c3d` · includes 2 tasks since r12 (Spanish, Khmer)". The task list is the room's own merge records between the live commit and the candidate, shown only to people who may see those tasks. **Release to customers** asks for exactly that sha.
- **Not the head:** "This isn't the newest build on `release` any more. 1 task has merged since you chose it (Khmer). Nothing was published, and customers still get r12." Button: **Release the newest instead**, which refreshes the candidate.
- **Would discard what's live:** "This build doesn't include what customers have now (r12, `9f8e7d6`). Publishing it would take those changes away. To go back on purpose, use Roll back." Button: **Roll back…**, which opens the existing rollback flow.
- **Can't verify:** "Podster couldn't check `release` on GitHub, so nothing was published. Customers still get r12. Try again in a few minutes."
- **Unexpected head:** "`release` on GitHub isn't where Podster left it. Nothing was published. Podster's operators have been told." Orange, since it needs someone.
- **A stale release in History** shows "Not published: a newer build was on `release`" or "Not published: it would have removed what was live", by its reason code.
- **Preview card, separate branches:** "Preview of `main` at `c3d4e5f`. To release this, promote it to `release` first." Buttons **Promote to release** (owner and admins) and, after a promotion, **Preview the release candidate**.
- **Settings:** the two branch rows, each with its state chip (**Ready**, **Setting up**, **Couldn't set up: <reason>**), a line under Release branch saying "Only Podster's promotions write this branch. Each promotion makes a new build, which needs its own approval," and, for phase one, the Preview branch shown read-only as the repository's default branch.

## 4. Data, routes, contracts and migrations

### 4.1 Migrations

Forward-only, each a new table so a rerun is safe, as the Workspace's recent steps are. The latest Workspace step on `main` is 78 (`apps/api/src/store.rs:999`); these take the next free numbers when built, and only one migration PR merges at a time.

| Where | Step | What |
| --- | --- | --- |
| Workspace DO | next | `release_branches (singleton PK, preview_branch TEXT NULL, release_branch TEXT NULL, state CHECK IN ('ready','setting_up','failed'), reason TEXT NULL, set_by, set_at)`. No row, or nulls, means the default branch for both, so every existing room keeps today's branches |
| Workspace DO | next | `release_branch_move (seq PK, branch_role CHECK IN ('preview','release'), sha, kind CHECK IN ('merge','promotion','start'), task_id NULL, promotion_id NULL, recorded_at)`. The room's own record of each confirmed move, from which the expected head is read. A task merge writes a `preview` row (and a `release` row when the branches are the same); filled once from `task_change.merge_sha` for confirmed merges, in merge order |
| Workspace DO | next | `release_promotion (id PK, expected_sha, pr_number NULL, merge_sha NULL, state CHECK IN ('pending','merged','failed','outcome_unknown'), reason NULL, requested_by, requested_at, updated_at)` |
| Workspace DO | next | `release_candidate (release_id PK, candidate_sha, branch_role, live_release_id NULL, contains_live CHECK IN (0,1) NULL, checked_at)`: what the request was decided on, which approval and the job compare against |
| D1 | none | No read model needs it |

`repo_link.default_branch` stays the record of the default branch. Branch names live only in `release_branches`.

### 4.2 Routes

The gateway translates; the API decides. All behind `RELEASES`, answered as unknown routes while it's off, as every M6 route is.

| Route | Who | What |
| --- | --- | --- |
| `GET /v1/workspaces/{ws}/release-config` | As today | Gains `preview_branch`, `release_branch`, `branches_state` and `branches_reason` |
| `PUT /v1/workspaces/{ws}/release-config` | As today: owner or admin, as a person | Gains optional `release_branch` (and `preview_branch` in phase two). Raises `version`. Refusals: `invalid_argument` for a bad name, `release_branch_exists`, `branch_setup_in_flight`, and today's |
| `GET /v1/workspaces/{ws}/release-candidate` | A person in the room who isn't a guest, as `listReleases` | `{ branch, sha, task_ids_since_live, live_task_ids, live_release_id, verified_at, state }`, where `state` is `ready`, `stale`, `unverified` or `unexpected`. Reads GitHub's head through the room, counted against the read budget, and cached for 30 seconds (proposed). Only tasks the caller may see are listed. `live_task_ids` (built after issue 951's staging check) names the tasks the live release carries, by the Preview branch's merges up to the one it came from, so Ship's step 1 leaves them out |
| `POST /v1/workspaces/{ws}/releases` | As today | `RequestRelease` gains `candidate: "release_branch_head"` with `expected_sha`, beside today's `task_id` and `commit_sha` form. New refusals: `release_candidate_stale`, `release_would_discard_live` (409), `release_branch_unverified` (503), `release_branch_unexpected` (409) |
| `POST /v1/workspaces/{ws}/releases/{release}/approve` | As today | The same new blocks, which end the release `failed` with their code in a 200 answer, as every failing fact at an approval does (3.3); `release_branch_unverified` is `standing_unknown` (503), nothing written |
| `POST /v1/workspaces/{ws}/release-promotions` | Owner or admin, as a person | `{ expected_sha }`. Records a promotion and queues its job. Refusals: `release_branch_same`, `promotion_in_flight`, `promotion_source_moved`, and the release config's own |
| `GET /v1/workspaces/{ws}/release-promotions` | As `listReleases` | The room's promotions, newest first, IDs, shas, states and reason codes |
| `POST /v1/workspaces/{ws}/release-promotions/{promotion}/recheck` | As `promoteRelease` | **Built** (R3–R6 follow-ups): for a promotion left `outcome_unknown` after the job gave up reading it, one more read by the job, which calls nothing again and records `merged` only on the job's own proof (the head is the merge commit, its parents the recorded head and `expected_sha`). So a promotion that did merge, which strands the room on `release_branch_unexpected`, can be recorded without an operator. Refusals: `not_found`, `promotion_not_unknown`, `promotion_in_flight` while another promotion is on its way, and the promotion's own. One asked for under an earlier configuration version is ended `release_config_changed` instead. Ship off doesn't refuse it |

`rollbackRelease` is unchanged and skips both blocks.

### 4.3 Contracts

- `packages/contracts/openapi.yaml`: the routes and fields above, the new `Error.code` values, and `ReleaseConfig`, `RequestRelease`, `ReleaseCandidate` and `ReleasePromotion` schemas.
- `packages/contracts/capabilities.yaml`: `deploy_release` keeps its shape and gains the new refusal codes in its description. `get_task_release_status` may say whether the task's merge is in the current candidate (yes, no, not known), **never a branch name**. No new capability: promotion is a person's.
- Events, ID-only: `release_branches.changed`, `release_branches.ready`, `release_branches.failed` (reason code), `release_promotion.requested`, `.merged`, `.failed` (reason code), told to the room's owner and admins who are people. A stale release is `release.failed` with its reason code, as today. **No branch name in any event or log.**

### 4.4 Code

- `crates/core`: `release_candidate` (pure): the candidate from the expected head and the live commit, the two blocks, and their codes; `release_branch_name` validation; the promotion's state machine, reusing `repo_merge`'s decisions. `releasable_commit` gains the promotion record as a second way a commit is Podster's.
- `crates/policy`: `authorize_release_config` covers the branch fields; a new `authorize_promotion`, same people as `authorize_approval`.
- `crates/core::provisioning`: the ruleset `include` list becomes the default branch plus an optional Release branch, and `verify_ready` checks exactly that.
- `apps/api`: the reads in [section 5](#5-github-reads-writes-and-app-permissions); the candidate check in `release_request`, `release_approval`, `release_recheck` and `release_commit`; the promotion job beside the merge job.
- `apps/web`: Ship's cards and Settings rows, after the demo mock.

## 5. GitHub reads, writes and App permissions

**No App needs a new permission for managed repositories.** What each call needs is from GitHub's documentation, read, not run; a spike confirms it before anything is built ([section 8](#8-build-order), R1).

| Call | Used for | App | Permission it needs | Held today? |
| --- | --- | --- | --- | --- |
| `GET /repositories/{id}/git/ref/heads/{branch}` (or `/branches/{branch}`) | The head, at request, approval and commit live, and for the candidate read | Release App | Contents: Read | **Yes** (`docs/staging.md:440`: Contents read, Metadata read) |
| `GET /repositories/{id}/compare/{live}...{candidate}` | Would it discard live? | Release App | Contents: Read | **Yes**, and already used for preview merge checks |
| `PUT /orgs/{org}/rulesets/…` or `PUT /repositories/{id}/rulesets/{ruleset}` | Add the Release branch to both rulesets, add the `creation` rule | Provisioning App | Administration: Read and write | **Yes** |
| `GET` of the rulesets | Readiness read-back | Provisioning App | Administration: Read | **Yes** |
| `POST /repositories/{id}/git/refs` | Create the Release branch at a reviewed commit | Merge App | Contents: Read and write | **Yes** |
| `POST /repositories/{id}/pulls`, `POST /statuses/{sha}`, `PUT /pulls/{n}/merge` | A promotion | Merge App | Pull requests: Read and write; Commit statuses: Read and write; Contents: Read and write | **Yes** |

- **The release App stays read-only.** It reads heads and compares only. Writes stay with the merge and provisioning Apps, as ADR 0009 separates them.
- **No webhook is needed.** Podster's own records know every move under the rulesets, and GitHub is read at the two points that matter.
- **Read budget.** Each request and each commit live costs one head read and at most one compare, taken from the deployment's release read budget (`release_read::reserve`). The candidate read is cached for 30 seconds per room (proposed).
- **What could still need the owner: settled by spike R1 (2026-12-03, [results](../spikes/release-branches-r1.md)); nothing is left for the owner here.** With the Release branch in both rulesets and `creation` in `podster-update`, the merge App created the branch with `POST /git/refs` (`201`) **only at a commit carrying its own `podster/review` status**: the review ruleset's `required_status_checks` rule, which has no bypass, applies to creating a ref, and its `pull_request` rule doesn't stop one. So no uncovered window is needed. A non-bypass token (the owner's, an organization owner) was refused creating, moving (fast-forward, force, contents API, `git push`) and merging into the branch, but **deleted it (`204`) until a `deletion` rule was added**. R1 changes R4 in three ways:
  1. The setup sets `podster/review` on the Preview branch's head with the merge App, then creates the branch at it, then reads the ref back. A refused creation answers only `422` "Reference update failed", with no rule named.
  2. `podster-update`'s rules for the Release branch are `update`, `creation` and `deletion`, all bypassed by the merge App alone.
  3. Readiness matches `podster-update` by name and include, because `kind()` in `crates/core/src/provisioning.rs` reads `creation`, `deletion` and `update` as the working copy's `podster/pr/*` ruleset. Runner's `checkProtected` only requires rules to be present, so it's unaffected.

  R1 also saw the promotion of section 3.4 work as written (refused unmarked `405`, merged with `sha` `200`, the Release head a merge commit whose second parent is `expected_sha`), the merge App refused a fast-forward of the Release branch (`422`), and `git/ref`, `branches` and `compare` answer `200` with a Contents-read token. It ran on private repositories (Team plan), with the owner's token standing in for the provisioning App and for an agent's token, and the merge App's token for the release App's reads.

## 6. Existing-repository rooms and managed rooms

- **Managed rooms** (ADR 0009) get everything above. Phase one: Release branch only. Phase two: Preview branch.
- **Rooms on an existing repository** ([EXISTING-REPO.md](EXISTING-REPO.md), the #741 working copies). **Release and previews are off there** (EXISTING-REPO.md question 9, decided by the architect on 2026-11-30). So the branch settings aren't shown, and Ship says what it says today. Nothing here changes that.
  - **For the later design that turns release on there**, three facts this design leaves to it:
    1. The working copy's default branch moves by two writers: Podster's merges, and `merge-upstream` syncs of the user's own branch, which bring in commits Podster never reviewed. A head reached by a sync isn't a Podster merge, so under [3.1](#31-the-candidate) it's never a candidate. Releasing in those rooms needs its own rule for what a reviewed head is.
    2. The user's work reaches their repository by an upstream pull request that **they** merge. The natural Release branch is the user's own branch, which Podster can't protect or write. Reading it needs the upstream App's Contents read on that repository (owner's answer to EXISTING-REPO question 2, 2026-12-02, "Provisioning + Contents read"), which is for that design to confirm.
    3. A separate Release branch inside the copy would need the copy's rulesets extended as in [3.4](#34-promotion-separate-release-branch), on a public copy only while `podsterdev` is on GitHub Free.

## 7. Questions for the owner

1. **May the rulesets cover a second branch?** A separate Release branch needs both of ADR 0009's rulesets to cover it, and the update ruleset to restrict its creation to the merge App. That's an edit to existing rulesets, which ADR 0009's provisioning never does today, and it changes a security control. It narrows what agents can do; it doesn't loosen anything. **Recommend: yes,** with readiness reading back exactly the default branch and the one Release branch, and nothing else.
2. **Preview branch other than the default branch: now or later?** It needs `merge_task`'s base check, Runner's base and the rulesets to follow it, and it changes where every task's pull request points. **Recommend: later.** Phase one shows the Preview branch as the default branch, read-only, and ships the configurable Release branch and the staleness blocks.
3. **Apply the staleness blocks to every room, default settings included?** It changes today's behaviour: releasing an older task's merge is refused where it was accepted. That's what the issue asks for. **Recommend: yes, for every room**, with no switch. Going back on purpose stays Roll back.
4. **An existing branch with the chosen name:** refuse, or adopt? Any agent token can make or move a non-default branch today (S-21), so an existing one may hold unreviewed code. **Recommend: refuse `release_branch_exists`**, and say "Pick a name that doesn't exist yet. Podster creates the branch from a reviewed build."
5. **Must a release candidate be previewed first?** With separate branches, every promotion makes a new sha that has no preview. **Recommend: no**, as today (M8 plan's Q6): offer **Preview the release candidate**, and say in the approval dialog when the build wasn't previewed. Requiring it is a one-line rule later.
6. **Who may promote?** **Recommend: the room's owner or an admin, as a person; never an agent**, the same people who approve a release. A promotion publishes nothing, but it is a merge into the branch customers get.
7. **Is an agent's `deploy_release` still accepted?** **Recommend: yes, for the current candidate only.** A task-named request whose commit isn't the candidate is refused `release_candidate_stale` with the candidate's sha, so the agent can ask again.

## 8. Build order

Each step its own PR. Contract and migration PRs merge one at a time.

| Step | What | Waits on |
| --- | --- | --- |
| R0 | This design approved, and the demo mock of Ship's branch rows, source lines and stale messages | Owner, questions 1 to 7 |
| R1 | Spike, in `podsterdev` on a throwaway repository: extend the rulesets to a second branch, create it with the merge App under a `creation` rule, refuse an agent token's push, create and merge a promotion pull request, read the head and compare with the release App. **Done 2026-12-03** ([results](../spikes/release-branches-r1.md)), on two private repositories, both deleted: creation works at a commit the merge App marked, `deletion` must be added, and readiness must match `podster-update` by name ([section 5](#5-github-reads-writes-and-app-permissions)). Not run: the provisioning, agent-token and release Apps' own tokens | Question 1 |
| R2 | Contracts and migrations ([4.1](#41-migrations), [4.3](#43-contracts)). **Built** (issue 835, slice R2): room step 89's `release_branches`, `release_promotion` and `release_candidate`, emptied by the room's erasure; `crates/core::release_branches`' name rule and setup states; and `ReleaseConfig`'s `preview_branch`, `release_branch`, `branches_state` and `branches_reason`, read from them. The other routes, fields and refusal codes in [4.2](#42-routes) and [4.3](#43-contracts) go into the contract with the code that answers them, in R3 to R5, so the contract never names what isn't built | R0 |
| R3 | Same-branch staleness: `crates/core::release_candidate`, the move records, the checks in request, approval, recheck and commit live, `getReleaseCandidate`, and Ship's cards. **This alone fixes the Spanish-and-Khmer case for every room.** **Server built** (slice R3, after R3a): `crates/core::release_candidate::check_branch`; `workspace::release_branch_check`, which reads the head of `releasing_branch` (else the default branch) and, only when a release is live and the request's record has no answer about that same release, one `compare/{live}...{candidate}`, with the release App's token, reserved from the read budget under the release's ID; the request records `release_candidate`; the approval and commit live read again (rows-only on the job's other passes); `release_branch_unexpected` tells operators by a finding, and is unverified instead while one of the room's merges is in flight, since GitHub moves before the room records a merge; `getReleaseCandidate` (`state` is `ready`, `unverified`, `unexpected` or `would_discard_live`; this design's `stale` isn't a state a head can be in), cached 30 seconds a room. Not built here: the request form `{ candidate: "release_branch_head", expected_sha }`, left to R5, whose promotions are heads no task names; a commit live left unverified ends `release_upload_expired` at its upload's hour, not `release_branch_unverified`; Ship's cards, in their own web PR | R2 |
| R3a | **Built first (PR for issue 835, slice 1):** `crates/core::release_candidate`, room step 84's `release_branch_move` (filled from confirmed merges, written by each confirmed merge), and the "not the head" block from the room's rows at request, approval and every pass of the job, `release_candidate_stale`, rollback and previews exempt. A merge confirmed after an unknown outcome, with no call on record, with no merge commit named, or while another merge was recorded during its flight records an `ambiguous` move that names no head, so the block fails closed until the next clean merge. Not yet: GitHub's head read and compare, `release_would_discard_live`, `getReleaseCandidate`, the other three tables, Ship's cards | Owner accepted the recommendations 2026-12-03 |
| R4 | Separate Release branch: settings, the setup job, rulesets and readiness. **Built** (PR 940, room step 92, `release_branch_setup`): `setReleaseConfig`'s `release_branch`, the setup job (rulesets moved update first, the start marked, the branch created and read back), a failed setup's revert, `releasing_branch` (the earlier branch releases until a new one is ready), and `ship_off` for every branch change ([rulings](RULINGS.md) [32](RULINGS.md#ruling-32), [36](RULINGS.md#ruling-36), [38](RULINGS.md#ruling-38) and [39](RULINGS.md#ruling-39)) | R1, R2 |
| R5 | Promotion: command, job, and Ship's Promote and Preview the release candidate. **Server built** (slice R5, room step 96, `release_promotion_job`): `promoteRelease` and `listReleasePromotions` (`crates/core::release_promotion`, `podster_policy::release::authorize_promotion`, the approvers' rule, never an agent; `ship_off`; GitHub not read by the command); the job, which checks the room's rows, then the requester, then reads the protections back with the provisioning App, then reads both heads with the merge App (the Release branch's must be the head the room recorded, else `release_branch_unexpected`), finds or opens the promotion's pull request, marks `expected_sha`, merges at it, and records a merge only from the read-back (head = merge commit, parents = recorded head and `expected_sha`), every unknown left `outcome_unknown` and never merged; `requestRelease`'s `{ candidate: "release_branch_head", expected_sha }` form, a person's only, and a promotion's merge commit releasable (`releasable_commit`'s second way, at request and every recheck); `previewReleaseCandidate` (`POST release-candidate/preview`); `getReleaseCandidate`'s tasks since live read through the Preview branch for a separate Release branch. Ship's screens in their own web PR | R4 |
| R6 | Staging run of the issue's acceptance tests | R3 to R5 deployed |
| Later | Preview branch other than the default branch | Question 2 |

**Acceptance tests,** from the issue, for R6, all against staging:

- **RB-01:** Spanish and Khmer merge in either order. The candidate holds both, and a request or approval of the older merge is refused `release_candidate_stale`.
- **RB-02:** a Preview branch build that wasn't promoted can't go live (`release_candidate_stale`); a promotion makes a new sha whose release needs its own approval; a merge between approval and commit live ends the release `release_candidate_stale`, and the live release keeps serving.
- **RB-03:** same-branch defaults release the head as before.
- **RB-04:** after a refused release, the live app answers with its marker unchanged.
- **RB-05:** a release whose candidate doesn't contain the live commit is refused `release_would_discard_live`, and a rollback to an earlier release still works and is recorded as a rollback.
- **RB-06:** with the release App unable to read (its installation narrowed for the run, by the owner), nothing publishes and the reason is `release_branch_unverified`. Owed to the owner, or marked NOT SHOWN.

## 9. What this design checked, and what it didn't

- **Checked, by reading `main`:** `releasable_commit` and `request_release`; the configuration-version recheck; `release_commit`'s stage, outside reads and `MAX_READ_AGE_MS`; the preview merge checks' compare with the release App; ADR 0009's rulesets on `~DEFAULT_BRANCH` and its readiness; the three Apps' and the release App's permissions in `docs/staging.md` and `EXISTING-REPO.md`; release being off in existing-repository rooms; Ship's settings model in `apps/web`.
- **Not checked by this design:** the GitHub calls in [section 5](#5-github-reads-writes-and-app-permissions) were read from documentation; spike R1 has since run them, with the gaps it lists ([results](../spikes/release-branches-r1.md)); whether `GET /git/ref` with the release App's token counts against the same rate as its tree reads; the demo, which has no branch screens yet.
- **Not designed here:** releasing from rooms on an existing repository ([section 6](#6-existing-repository-rooms-and-managed-rooms)); more than one Release branch or environment; scheduled or automatic promotion.
