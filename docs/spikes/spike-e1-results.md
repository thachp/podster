# Spike E1 results: forking a user's repository by App

**Run 2026-11-30** (16:00 Pacific; the log's UTC times read 2026-12-01 00:00), against `main` at `f95a68f15285b88dab19a43f6993cd6fe9cdb879`, following [spike-e1-plan.md](spike-e1-plan.md) for [Use an existing GitHub repository](../spec/EXISTING-REPO.md) (issue 741). The runner is [`spikes/spike-e1/run.mjs`](../../spikes/spike-e1/run.mjs); it holds no IDs or names and reads them from the wizard's `~/.podster/existing-repo-e1/`.

**Result: stop at step 1 of the public run.** The App with Metadata read, Contents read and Pull requests write can't fork. GitHub refused the fork call with both installation tokens and named the permissions it would accept: **`administration=write,contents=read`** or **`contents=read,repository_creation=write`**. Under the plan's stop rule ("the fork needs more"), the run stopped there, nothing was created, and the private run wasn't started, since the plan runs it only after the public run passes. No permission or token was widened to get past it.

Names are redacted: the test account is `<test-owner>`, the sources `<public>` and `<private>`, and installation IDs are left out.

## The calls

All from the public run, in order. "Accepted" is GitHub's `X-Accepted-GitHub-Permissions` response header.

| Step | Call | Token | Status | Accepted | What it showed |
| --- | --- | --- | --- | --- | --- |
| 0 | `GET /app` | JWT | 200 | — | `id` matches `E1_APP_ID`; permissions exactly `contents: read, metadata: read, pull_requests: write` |
| 0 | `GET /app/installations` | JWT | 200 | — | Two live installations, neither suspended, both with the same three permissions: `podsterdev` on `all` repositories; the test account (an organization) on `selected` |
| Tokens | `POST /app/installations/{podsterdev}/access_tokens` | JWT | 201 | — | T_dest: the three permissions, `all` |
| Tokens | `POST /app/installations/{test account}/access_tokens` | JWT | 201 | — | T_src: the three permissions, `selected` |
| 0 | `GET /repos/<public>` | T_src | 200 | `metadata=read` | `default_branch` `main`, `private: false`, `visibility: public`, `allow_forking: true` |
| 0 | `GET /orgs/podsterdev` | Fixture | 200 | — | `plan.name` is **`team`** |
| 0 | `GET /repos/podsterdev/e1-fork-public-<date>` | T_dest | 404 | `metadata=read` | No fork before the run |
| 1 | `POST /repos/<public>/forks` | T_src | **403** | `administration=write,contents=read; contents=read,repository_creation=write` | "Resource not accessible by integration" |
| 1 | `POST /repos/<public>/forks` | T_dest | **403** | `administration=write,contents=read; contents=read,repository_creation=write` | "Resource not accessible by integration" |

Body sent both times, as the plan gives it: `{"organization": "podsterdev", "name": "e1-fork-public-<date>", "default_branch_only": true}`.

Steps 2 to 5 weren't reached, so merge-upstream, the cross-fork pull request, `maintainer_can_modify` on an organization-owned fork and the App's delete were not tested. The fixture made no writes.

## Against the plan

| Plan item | Result |
| --- | --- |
| Preflight | Pass: the App, both installations, the source and `podsterdev`'s plan are as the plan needs |
| Step 1, fork `202` with one of the two tokens | **Stop:** `403` with both; the header names `administration=write` or `repository_creation=write`, each beyond the three |
| Steps 2 to 5 | Not run |
| Private run | Not run: the plan runs it only after the public run passes. `podsterdev` does read `team`, so the plan's precondition for it holds |
| Clean-up leaves nothing behind | Pass: nothing was made (checked below) |

## What it means for EXISTING-REPO.md

- **Section 6's table isn't valid.** Forking by App needs, besides Contents read, one of two permissions GitHub names: **Administration write** (repository), or **`repository_creation` write**. The header lists them as alternatives separated by `;`, each paired with `contents=read`. GitHub's App permission list wasn't checked here for what `repository_creation` is or where it's set; read literally it's a permission to create repositories, which on `podsterdev` is the point of the call, but an App's permissions are the same on every installation, so the user would be asked for it too. Either way, section 6's "nothing else" no longer holds, and the design has to go back to the owner, as section 4, section 6 and [question 3](../spec/EXISTING-REPO.md#11-questions-for-the-owner) say.
- **The minimum App permissions for forking**, as GitHub reports them for this call: `contents=read` plus `administration=write`, or `contents=read` plus `repository_creation=write`. Pull requests write wasn't reached, so whether it alone opens the cross-fork pull request is still open.
- **Both installation tokens get the same answer,** so which side's token makes the fork call doesn't change the permission needed.
- **Private forks on Team: not tested.** `podsterdev` reads `team`, but the private run was correctly not started after the public stop. Section 2's private-fork facts remain docs-only.
- **Options for the owner, for the architect to frame:** (a) give the fork to an App that lives only on `podsterdev` and already holds Administration write there, if a fork by an App installed only on the destination is possible (the docs say both sides are needed; untested); (b) ask users for the wider permission; (c) [question 3](../spec/EXISTING-REPO.md#11-questions-for-the-owner)'s machine-user fallback; (d) not building it. A second spike that tries any of these needs the owner's approval, because it changes the App's permissions, which this spike was told not to do.

## Clean-up

Nothing was created: both fork calls were refused, and the fixture made no writes. Checked after the run, with `GET`:

- `podsterdev/e1-fork-public-<date>` and `podsterdev/e1-fork-private-<date>`: both `404`;
- no repository in `podsterdev` named `e1-fork-*`;
- `<public>` and `<private>`: 0 pull requests in any state, 0 forks.

The test App, its two installations and the two test repositories stay for the owner to delete, as the plan's "Afterwards" says.

## What went wrong, or differs from the plan

- The plan says results go in `spikes/existing-repo-e1/`; the builder's brief put them here and the runner in `spikes/spike-e1/`.
- The test account is an organization, not a personal account; the plan allows "the two throwaway repositories or the test organization".
- Nothing else: no guard refusal, no unexpected status before step 1.
