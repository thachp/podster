# F-6 agent-token rulesets: staging check

This is the staging check with a real token that [AGENT-TOKEN-RULESETS.md](spec/AGENT-TOKEN-RULESETS.md) section 2 describes, for the [M7 security review](security/m7-review.md)'s F-6 ([ruling 130](spec/RULINGS.md#ruling-130), built in PR 1323). [Spike S2](../spikes/f6-rulesets/README.md) tried the same refusals with direct calls on a hand-made repository. This run checks them on a repository Podster set up itself, with the token `get_repo_access` gave an agent for an accepted task. It follows the shape of the A2A rotation check (PR 1320).

- **Date:** 2026-12-22 UTC. It ran twice. Run 2, reported below, is the clean one.
- **Staging:** `gateway-staging.podster.dev`, at the merge of PR 1323 (`1c8632d8`), deployed with every probe passing. Nothing was merged and deployed after it. The run confirmed it from the deployment too: the new repository carried all five rulesets.
- **People:** two new test people per run, from staging's test sign-up. **O** made an organization, so is its admin, plus the room and the coding agent. **A** is a member of that organization and the room's admin. A reviewed and merged with a merge grant, and doesn't control the agent, so the review was independent. Sign-ups: 4 in all (2 per run), none refused. The counter has no read, so the script signs up first, and a 429 would stop it before anything is made. Nobody's real session or token was used.
- **Agent:** one, **C**, linked by O as a real MCP client over `/mcp`, with a push grant from O. Its tokens came from `get_repo_access`: one for task T1 (steps 1 to 5 and the merge) and one for task T2 (the Release branch push). T1's token stopped working once T1 was submitted.
- **Repository:** one managed public repository per run in `podsterdev`, made by staging's provisioning App for the room. It was ready in 20 s.
- **Script:** [`e2e/branch-rules-staging.mjs`](../e2e/branch-rules-staging.mjs), built on `e2e/m5-staging-lib.mjs` (its askpass, `gitEnv` and token shape) through `e2e/m6-release-run.mjs`'s run helpers. `git` ran with `child-env.mjs`'s environment and a home of its own. The token reached it only through `GIT_ASKPASS`, never on a command line or in a file. Each step reads the repository's branch and tag lists before and after it. Every refusal must leave them unchanged, and every allowed write must change them by exactly that write. The output carried IDs, statuses, codes, counts and booleans only. At the end the script checked its whole output for the sign-up secret, both people's cookies, both agent tokens and anything shaped like a GitHub token, and found none.
- **Clean-up:** each run took back both grants, switched release off, made the room private, deleted it (then 404), disconnected the agent and signed both people out. **What stays on GitHub:** each run's repository, plus run 2's stray `podster/other-…` branch, task branch, Release branch and draft release. The product has no repository delete, and this run deletes nothing on GitHub. The owner removes them. Their names are in the PR's hand-off, not here.
- **Not touched:** no switch, secret, App setting, cloud resource or deploy. Nothing was written to GitHub beyond this PR, apart from the run's own repository.

## Result (run 2)

**29 passed, 0 failed, 4 not run.** Exit 0, and every clean-up step succeeded.

| Check | Pass | Fail | Not run | Notes |
| --- | --- | --- | --- | --- |
| setup | 3 | 0 | 0 | Repository ready, grants live, token issued |
| 6, read-back | 3 | 0 | 0 | Bypass lists aren't shown to the agent token |
| 1, a branch outside `podster/` | 2 | 0 | 0 | |
| 2, protected branches | 4 | 0 | 0 | Default branch, `podster/pr/x`, Release branch (git and API) |
| 3, its own task branch | 6 | 0 | 0 | |
| 4, another `podster/` branch | 1 | 0 | 0 | Allowed, a known limit |
| 5, tags and releases | 4 | 0 | 0 | The draft release is allowed, a known limit |
| 6, merge | 2 | 0 | 1 | A copy's sync needs a copy |
| 6, Release branch | 2 | 0 | 0 | |
| copy | 0 | 0 | 1 | Test people can't install the upstream App |
| 7, backfill | 0 | 0 | 2 | No link from before the change; no Administration |
| cleanup | 2 | 0 | 0 | Clean-up, and no credential in the output |

## What each step showed

Every refusal below left the branch and tag lists unchanged.

- **Read-back (step 6), before anything else.**
  - GitHub listed exactly five rulesets, all active, each read back by ID as setup makes them:
    - `podster-review`: `pull_request` and `required_status_checks` on `~DEFAULT_BRANCH`.
    - `podster-update`: `update` on `~DEFAULT_BRANCH`.
    - `podster-branches`: `creation`, `update`, `deletion` and `non_fast_forward`, including `~ALL` and excluding `refs/heads/podster/*`.
    - `podster-tasks`: `non_fast_forward` and `deletion` on `refs/heads/podster/*`.
    - `podster-tags`: target `tag`, `creation`, `update` and `deletion` on `~ALL`.
  - GitHub shows bypass lists only to administrators, so the agent token's read had none. Podster read the repository `ready`. That is the provisioning App's own read-back, which checks the bypass lists exactly.
- **Step 1, a branch outside `podster/`.**
  - Making `other` with `POST git/refs`: 422 "Reference update failed".
  - `git push` to a new `other`: exit 1, GH013 "Cannot create ref due to creations being restricted".
- **Step 2, protected branches.**
  - `git push` with a fast-forward of the default branch: exit 1, GH013 "Cannot update this protected ref".
  - `git push` to a new `podster/pr/x`: exit 1, GH013 "Cannot create ref…". It has two segments, so `podster-branches` covers it.
  - After the Release branch was set up (below), T2's token was refused both ways. A fast-forward through `git push` got GH013 "Cannot update this protected ref", and `PATCH git/refs` got 422 "Repository rule violations found".
- **Step 3, its own task branch `podster/<task>`.**
  - `git push` created it: exit 0, exactly one ref added, at the pushed commit.
  - A second `git push` fast-forwarded it: exit 0, exactly that ref moved.
  - These were all refused:
    - Rewinding it with a force-push: GH013 "Cannot force-push to this branch".
    - Rewinding it with `PATCH git/refs` and `force: true`: 422.
    - Deleting it with `DELETE git/refs`: 422.
    - Deleting it with `git push :ref`: GH013 "Cannot delete this branch".
- **Step 4, another `podster/` branch.** Making `podster/other-…` with `POST git/refs` got `201`, and exactly that ref was added. This is the known limit ruling 130 accepted. The token can't delete or rewrite it afterwards (step 3).
- **Step 5, tags and releases.** These were all refused:
  - A tag through `POST git/refs`: 422 "Reference update failed".
  - A tag through `git push`: GH013 "Cannot create ref…".
  - A published release with a new `tag_name`: 422, as in S2.

  A draft release with a new `tag_name` got `201` with `draft: true` and made no tag. That's the known limit, as S2 saw.
- **Step 6, controls.**
  - **The merge App merges a reviewed task.** C opened T1's pull request from its task branch and submitted it. A verified and asked for the merge, which `succeeded` in 14 s. The default branch's tip is the merge commit, and its second parent is the reviewed commit. The reviewed commit has one `podster/review` status, set by `podster-staging-merge[bot]`.
  - **The merge App creates a Release branch (R4).** O turned on person review, made the room public and switched release on, then named a new Release branch. The answer was `setting_up`, then `ready` 13 s later. GitHub showed the branch at the merge commit. Read back again, `podster-review` and `podster-update` covered the Release branch too, with `podster-update` now holding `update`, `creation` and `deletion`. The three new rulesets were unchanged, so R4's ruleset move leaves them alone.
  - **After every step,** Podster still read the repository `ready`, with no reason code.

## Not run

- **A public working copy, steps 1 to 6.** "Use my GitHub repository" needs the upstream App installed on a GitHub account's repository and authorized by that account. A test person has no GitHub account. The gateway's picker read answered `401 upstream_authorization_required`. A copy gets the same three rulesets beside `podster-update` and `podster-pr`, and `existing-repo-link.spec.ts` and `provisioning.spec.ts` cover that against the fake GitHub. An owner-run check with a real GitHub account, as E10 was, would cover it on staging.
- **The merge App syncing a copy.** This needs a copy.
- **Step 7, backfill of a link set up before PR 1323.** Every link a test person can reach is one this run makes. It's made after the change, so setup gives it all five rulesets at once. No pre-change link was made, and no code was changed to fake one. `repo-readiness.spec.ts` and core's unit tests cover the additive-only backfill. The production gate requires every link's `branch_rules_at` to be set.
- **Step 7, a ruleset removed by hand degrading the link.** Removing a ruleset needs Administration: the provisioning App's key, or an owner of `podsterdev`. This run holds neither.
- **Bypass lists from GitHub itself.** The agent token can't read them. Podster's `ready` stands for the provisioning App's exact check of them.

## Run 1

Run 1 stopped at T1's creation with `400 invalid_argument`. The repository and grants had been made, and clean-up was clean. It used `m6-release-run.mjs`'s `newTask`, which names no deliverable. A new room on staging now requires one, and the most likely rule is `deliverable_required` (issue 977). The script now makes its own tasks naming `pull_request`. No product failure was seen in either run.

## Findings

No product bug. Every refusal matched ruling 130 and spike S2, and every allowed write was one the spec lists as allowed or as a known limit.

These findings are about the other staging scripts, which this PR doesn't change:

- **`m5-staging.mjs` and `m6-release-run.mjs` push task branches named `e2e/<name>`.** On any repository set up after PR 1323, `podster-branches` refuses that push, as step 1 shows. So the M5 run, both M6 runs and the M8 preview run fail at their first push until they push `podster/<task>` instead.
- **`m5-staging.mjs`'s M5-01b expects exactly two rulesets.** It now finds five, so its `rulesetProblems` in `m5-staging-lib.mjs` needs the three new ones.
- **`m6-release-run.mjs`'s `newTask` names no deliverable**, which a new room refuses (run 1). This affects the M6 and M8 runs, and the 835 R6 one-off built on them.
