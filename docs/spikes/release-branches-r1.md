# Spike R1 results: a protected Release branch

**Run 2026-12-03** (23:40 to 23:43 Pacific; 07:40 to 07:43 UTC on 2026-12-04), for [Release branches](../spec/RELEASE-BRANCHES.md) step R1 ([section 8](../spec/RELEASE-BRANCHES.md#8-build-order)) and [issue 835](https://github.com/thachp/podster/issues/835). The owner approved it on 2026-12-03 ("Yes, run R1"). The rulesets are built exactly as `ruleset_body` in `apps/api/src/github.rs` builds them on `main` at `6b0aa432`, then extended as [section 3.4](../spec/RELEASE-BRANCHES.md#34-promotion-separate-release-branch) step 1 says.

**Answer to section 5's open question:** yes. With `refs/heads/release` added to both rulesets and a `creation` rule in `podster-update`, the merge App created the branch with `POST /git/refs` (`201`), **but only at a commit that already carried its own `podster/review` status.** At an unmarked commit it was refused (`422`), twice. The review ruleset's `required_status_checks` rule, which has no bypass actor, applies to creating a ref; its `pull_request` rule doesn't stop a creation. So the setup never needs a window in which the branch is uncovered: it marks the commit, then creates the branch. No new App permission was needed.

**One gap in the design:** without a `deletion` rule, the non-bypass token **deleted** the Release branch (`204`). The `creation` rule then stopped it making the branch again, but the branch was gone. Adding `deletion` to `podster-update` closed it (`422`, twice).

## How it ran

- **Two throwaway repositories**, each private, in `podsterdev` (Team plan), created with `auto_init` and deleted by the script's `EXIT` trap. Run 1 is the steps the brief gave; run 2 isolates which rule did what. Each repository's delete answered `204`, and reads of it by name and by ID then answered `404`. Listing the organization's repositories afterwards found no `r1-spike-*` name.
- **The merge App** is ID `5695088`, the bypass actor in `apps/api/wrangler.jsonc` (`GITHUB_MERGE_APP_ID`); `GET /app` with its JWT answered that ID, with Actions read, Contents write, Metadata read, Pull requests write and Commit statuses write. Its organization installation covers all repositories, so nothing was added to it. Each run minted one installation token scoped to that run's repository (`201`, `selected`, one repository) and revoked it at the end (`204`). The key was read only by the signing script and never printed.
- **The non-bypass writer** was the owner's own `gh` login, an organization owner and not a bypass actor. It created the repositories and rulesets (the provisioning App's key wasn't used) and stood in for an agent's token. It holds far more than an agent's Contents-write token, so what it was refused, an agent's token would be refused too on the same paths; that last step is inferred, not run.
- **The release App wasn't used.** Its reads (step 6) ran with the merge App's token, which has Contents read too.
- Names below: `<repo>` for the repository; repository, installation and ruleset IDs are left out. Every call went to `/repositories/{id}/…`, as Podster's code calls GitHub.

## Run 1: the steps

### Rulesets (step 2)

| # | Call | Token | Status |
| --- | --- | --- | --- |
| 2.1 | `POST rulesets`: `podster-review` on `~DEFAULT_BRANCH`, as provisioning makes it | owner | 201 |
| 2.2 | `POST rulesets`: `podster-update` on `~DEFAULT_BRANCH`, as provisioning makes it | owner | 201 |
| 2.3 | `PUT rulesets/{review}`: include `~DEFAULT_BRANCH` and `refs/heads/release` | owner | 200 |
| 2.4 | `PUT rulesets/{update}`: the same include, rules `update` and `creation` | owner | 200 |
| 2.5 | `GET` each ruleset | owner | 200, 200 |
| 2.6 | `GET` each ruleset | merge App | 200, 200 |

Read back with the owner's token: `podster-review` active, include `["~DEFAULT_BRANCH","refs/heads/release"]`, exclude empty, rules `pull_request` and `required_status_checks` (`podster/review` pinned to integration `5695088`), bypass list empty; `podster-update` active, the same include, rules `update` and `creation`, bypass exactly the merge App (`Integration`, `always`). The merge App's token read the same rulesets with **no `bypass_actors` field at all**, as ADR 0009 saw on a public repository, so the read-back stays with the provisioning App. This is the first time ADR 0009's rulesets were read back on a **private** repository on a paid plan.

### Creating the branch (step 3)

| # | Call | Token | Status | GitHub's message |
| --- | --- | --- | --- | --- |
| 3.1 | `POST git/refs` `refs/heads/release` at `main`'s unmarked head | owner | **422** | "Reference update failed" |
| 3.2 | the same | merge App | **422** | "Reference update failed" |
| 3.3 | `POST statuses/{main head}` `podster/review` success | merge App | 201 | |
| 3.4 | `POST git/refs` `refs/heads/release` at that now-marked head | merge App | **201** | |
| 3.10 | `GET git/ref/heads/release` | merge App | 200 | the head is `main`'s head |
| 3.11 | `GET rules/branches/release` | merge App | 200 | `pull_request`, `required_status_checks` (review ruleset), `update`, `creation` (update ruleset) |

A refused creation says only "Reference update failed", with no rule named, unlike a refused update.

### The non-bypass token against the branch (step 4)

| # | Call | Token | Status | GitHub's message |
| --- | --- | --- | --- | --- |
| 4.1 | Control: `POST git/refs` `refs/heads/release2` (not covered) | owner | 201 | |
| 4.3 | `POST git/commits`, a loose commit on `main`'s head | owner | 201 | |
| 4.4 | `PATCH git/refs/heads/release` to it, `force: false` | owner | **422** | "Changes must be made through a pull request. Required status check "podster/review" is expected. Cannot update this protected ref." |
| 4.5 | the same with `force: true` | owner | **422** | the same three |
| 4.6 | `PUT contents/agent.txt` on `release` | owner | **409** | the same three |
| 4.7 | `git push origin HEAD:refs/heads/release` over SSH, the owner's own key | owner | **rejected**, exit 1 | "GH013: Repository rule violations found … Cannot update this protected ref" |
| 4.8–4.9 | a file on `release2`, a pull request `release2` → `release` | owner | 201, 201 | |
| 4.10 | `POST statuses/{its head}` `podster/review` success | owner | 201 | |
| 4.11 | `PUT pulls/{n}/merge` with `sha` | owner | **405** | "Required status check "podster/review" was not set by the expected GitHub app. Cannot update this protected ref." |
| 4.12 | close that pull request | owner | 200 | |
| 4.13 | `DELETE git/refs/heads/release` | owner | **204: deleted** | |
| 4.14 | `POST git/refs` `refs/heads/release` at the loose commit | owner | **422** | "Reference update failed" |
| 4.15 | `POST git/refs` `refs/heads/release` at `main`'s (marked) head | merge App | 201 | |
| 4.16 | `PUT rulesets/{update}`: rules `update`, `creation`, `deletion` | owner | 200 | |
| 4.17 | `DELETE git/refs/heads/release` | owner | **422** | "Cannot delete this branch" |
| 4.18 | `GET git/ref/heads/release` | merge App | 200 | still `main`'s first head |

### A reviewed merge to `main`, then a promotion (step 5)

| # | Call | Token | Status | Note |
| --- | --- | --- | --- | --- |
| 5.1.a–c | branch `feat-1`, a file on it, a pull request to `main` | owner | 201 ×3 | |
| 5.1.d | `POST statuses/{feat-1 head}` `podster/review` | merge App | 201 | as `merge_task` marks |
| 5.1.e | `PUT pulls/{n}/merge` `sha` = that head, `merge` | merge App | 200 | merge commit on `main` |
| 5.4 | `PATCH git/refs/heads/release` to `main`'s new head, `force: false` (fast-forward, the path section 3.4 doesn't propose) | merge App | **422** | "Changes must be made through a pull request." |
| 5.7 | `POST pulls` base `release`, head `main` | merge App | 201 | the promotion pull request; its head is `expected_sha` |
| 5.8 | `PUT pulls/{n}/merge` `sha` = `expected_sha`, before marking | merge App | **405** | "Required status check "podster/review" is expected." |
| 5.9 | `POST statuses/{expected_sha}` `podster/review` | merge App | 201 | |
| 5.10 | `PUT pulls/{n}/merge` `sha` = `expected_sha`, `merge` | merge App | **200** | |
| 5.11 | `GET git/ref/heads/release` | merge App | 200 | the head is the merge's sha |
| 5.12 | `GET git/commits/{release head}` | merge App | 200 | parents: the old Release head, then `expected_sha` (second parent, as 3.4 step 3 checks) |
| 5.13 | `GET pulls/{n}` | merge App | 200 | `merged: true`, `merge_commit_sha` the same |

### Reads (step 6), with the merge App's token

| # | Call | Status | Answer |
| --- | --- | --- | --- |
| 6.1 | `GET git/ref/heads/release` | 200 | |
| 6.2 | `GET branches/release` | 200 | `protected: true`, the promotion's sha |
| 6.3 | `GET compare/{first release head}...{release head}` | 200 | `ahead`, ahead 3, behind 0 |
| 6.4 | `GET compare/{release head}...{main head}` | 200 | `behind`, 0 and 1 |
| 6.5 | `GET compare/{main head}...{release head}` | 200 | `ahead`, 1 and 0 |
| 6.6 | `GET` each ruleset (owner) | 200, 200 | as 2.5, with `deletion` added to `podster-update` |

## Run 2: which rule did what

A fresh repository, with `podster-review` on both refs and `podster-update` on both refs with `update`, `creation` and `deletion` from the start.

| # | Call | Token | Status | What it isolates |
| --- | --- | --- | --- | --- |
| R2.3 | `POST git/refs` `release` at unmarked `main` | merge App | **422** | repeats 3.2 |
| R2.4 | `PUT` review ruleset back to `~DEFAULT_BRANCH` only | owner | 200 | |
| R2.5 | `POST git/refs` `release` at unmarked `main` | merge App | **201** | with the review ruleset off `release`, the unmarked commit is fine: **the status check is what refused 3.2** |
| R2.6 | `DELETE git/refs/heads/release` | merge App | 204 | the App bypasses `deletion` |
| R2.7 | `PUT` review ruleset on both refs again | owner | 200 | |
| R2.8 | `POST statuses/{main head}` `podster/review` | merge App | 201 | |
| R2.9 | `POST git/refs` `release` at **marked** `main` | owner | **422** | status satisfied, so **`creation` refused the non-bypass token** |
| R2.10 | the same | merge App | 201 | |
| R2.11 | `DELETE git/refs/heads/release` | owner | **422** | "Cannot delete this branch" |
| R2.12 | Control: `PUT` update ruleset without `creation` | owner | 200 | |
| R2.13 | `DELETE git/refs/heads/release` | merge App | 204 | |
| R2.14 | `POST git/refs` `release` at marked `main` | owner | **201** | without `creation`, the non-bypass token makes the branch at any marked commit |

## What's confirmed

On a private repository on the Team plan, seen once or twice each:

- **The merge App can create the Release branch under the rules**, at a commit it has marked `podster/review` (3.4, R2.10). It needs no permission it doesn't hold.
- **A non-bypass token can't create it** (3.1, 4.14, R2.9), **move it** by fast-forward, force, the contents API or `git push` over SSH (4.4 to 4.7), **merge into it** even with its own `podster/review` status on the head (4.11), or, **once `deletion` is added, delete it** (4.17, R2.11).
- **The `creation` rule matters.** Without it, the non-bypass token created the branch at a marked commit (R2.14), and marked commits are every reviewed pull request head.
- **An organization owner is held by these rulesets** on every path tried here, through the API and through `git push`. ADR 0009 listed that as not tried.
- **The promotion works as section 3.4 says:** the merge App opens the pull request, is refused merging it unmarked (`405`), marks `expected_sha`, merges with `sha` and the `merge` method (`200`), and the Release head is a merge commit whose second parent is `expected_sha`.
- **The fast-forward path is closed even to the merge App** (5.4, `422`), by the review ruleset's `pull_request` rule, which has no bypass. That's what section 3.4's "considered and not proposed" relies on.
- **Head reads and compares work** with a Contents-read token: `git/ref`, `branches` and `compare` all `200`.

## What differs from the design

1. **The setup must mark the commit before it creates the branch.** Section 3.4 step 3 creates the Release branch "at the Preview branch's current head, which is a commit Podster merged and confirmed". That head is a merge commit, and `merge_task` marks the pull request's head, not the merge commit, so the head is unmarked and creation is refused. The setup has to set `podster/review` on that head with the merge App, then create the ref, then read it back. A promotion already marks the Preview branch's head the same way (section 3.4, promotion step 3), and the `update` rule still keeps every other token from merging or moving anything to a marked commit.
2. **`podster-update` needs a `deletion` rule** for the Release branch. Without it, an agent's token can delete the branch (4.13). It can't make it again, so nothing unreviewed is released, but releasing from the room stops until Podster makes the branch again. `deletion` also lands on the default branch, which GitHub already won't delete, so it changes nothing there.
3. **Readiness must tell `podster-update` from the working copy's `podster/pr/*` ruleset by more than its rules.** `kind()` in `crates/core/src/provisioning.rs` reads `creation`, `deletion` and `update` as `Kind::PrBranches`, which must include only `PR_BRANCHES_REF`. An extended `podster-update` has exactly those rules, so R4's readiness check has to match by name and include, and accept `~DEFAULT_BRANCH` plus the Release branch. Runner's `checkProtected` only requires rules to be present, so extra rules don't refuse it.
4. **A refused creation gives no reason.** GitHub answers `422` "Reference update failed" for both the status refusal and the `creation` refusal, while a refused update names the rules. The setup can't read a reason from it; it should mark, create, and on a `422` read the ref back, as the design already says it does.
5. **The repository was private, not public** as R1's row said. The organization is on the Team plan, and private managed repositories are the owner's direction (2026-11-30). The rulesets behaved as ADR 0009 saw them on a public repository, on these paths.

## What this didn't check

- The provisioning App's token for writing and reading the rulesets: the owner's token did both.
- A real agent token from the agent-token App: the owner's token stood in, as a writer with more reach.
- The release App's token: the merge App's token did the reads.
- Organization-level rulesets, `bypass_mode` other than `always`, and squash or rebase merges.
- Rate limits, and whether `GET /git/ref` counts against the release App's read budget the way tree reads do.
- Anything on a public repository or on the Free plan.
- Everything ran once (run 1) or twice (the creation and deletion results, across runs 1 and 2), on one day, in one organization.
