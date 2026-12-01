# Spike E1 results: forking a user's repository by App

**Run 2026-11-30** (16:00 Pacific; the log's UTC times read 2026-12-01 00:00), against `main` at `f95a68f15285b88dab19a43f6993cd6fe9cdb879`, following [spike-e1-plan.md](spike-e1-plan.md) for [Use an existing GitHub repository](../spec/EXISTING-REPO.md) (issue 741). The runner is [`spikes/spike-e1/run.mjs`](../../spikes/spike-e1/run.mjs); it holds no IDs or names and reads them from the wizard's `~/.podster/existing-repo-e1/`.

**First run: stop at step 1 of the public run.** **Reruns (2026-11-30 and 2026-12-01): stop at preflight** ([below](#rerun-2026-11-30-with-repository-creation-write)). The App with Metadata read, Contents read and Pull requests write can't fork. GitHub refused the fork call with both installation tokens and named the permissions it would accept: **`administration=write,contents=read`** or **`contents=read,repository_creation=write`**. Under the plan's stop rule ("the fork needs more"), the run stopped there, nothing was created, and the private run wasn't started, since the plan runs it only after the public run passes. No permission or token was widened to get past it.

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

- **Section 6's table isn't valid.** Forking by App needs, besides Contents read, one of two permissions GitHub names: **Administration write**, or **Repository creation write** (`repository_creation`). Repository creation is a repository permission that lets an App create repositories in the account it's installed on, and gives nothing over existing repositories ([permissions required for GitHub Apps](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps)). It's much narrower than Administration write, but it's still beyond the three, and an App's permissions are the same on every installation, so each user would be asked for it too. Section 6's "nothing else" no longer holds, and the change came back to the owner, as section 4, section 6 and [question 3](../spec/EXISTING-REPO.md#11-questions-for-the-owner) say. The owner added it on 2026-11-30; see the rerun below.
- **The minimum App permissions for forking**, as GitHub reports them for this call: `contents=read` plus `administration=write`, or `contents=read` plus `repository_creation=write`. Pull requests write wasn't reached, so whether it alone opens the cross-fork pull request is still open.
- **Both installation tokens get the same answer,** so which side's token makes the fork call doesn't change the permission needed.
- **Private forks on Team: not tested.** `podsterdev` reads `team`, but the private run was correctly not started after the public stop. Section 2's private-fork facts remain docs-only.
- **Options for the owner, for the architect to frame:** (a) give the fork to an App that lives only on `podsterdev` and already holds Administration write there, if a fork by an App installed only on the destination is possible (the docs say both sides are needed; untested); (b) ask users for the wider permission; (c) [question 3](../spec/EXISTING-REPO.md#11-questions-for-the-owner)'s machine-user fallback; (d) not building it. A second spike that tries any of these needs the owner's approval, because it changes the App's permissions, which this spike was told not to do.

## Rerun 2026-11-30, with Repository creation write

The owner added **Repository creation: write** to the test App on 2026-11-30, left Administration at No access, and reported accepting the update on both installations. The runner's preflight now requires the App, both installations and both installation tokens to hold exactly Contents read, Metadata read, Pull requests write and Repository creation write, and stops on anything else.

| Step | Call | Token | Status | Accepted | What it showed |
| --- | --- | --- | --- | --- | --- |
| 0 | `GET /app` | JWT | 200 | — | `id` matches; permissions exactly the four expected, no Administration |
| 0 | `GET /app/installations` | JWT | 200 | — | `podsterdev` (`all`): the four. **The test account (`selected`): still only `contents: read, metadata: read, pull_requests: write`**, without `repository_creation` |

**Stop at preflight, public run.** The test account's installation hasn't accepted the new permission, so the App doesn't hold the same permissions on both sides. A second check a minute later gave the same answer (16:10 and 16:11 Pacific). No token was minted after the check, no write was made, and the private run wasn't started.

To go on, the test account's owner accepts the pending permission request on that installation in its GitHub settings, and the run is started again. Whether the fork needs Repository creation on the source side at all, or only on `podsterdev`, is something the rerun would show, but the plan doesn't allow running with mismatched installations, so it wasn't tried.

### Second rerun, 2026-12-01

The owner reported that Repository creation write had been accepted on the test account's installation. The runner was started again at 02:47 Pacific (10:47 UTC) and stopped at the same preflight check.

| Step | Call | Token | Status | Accepted | What it showed |
| --- | --- | --- | --- | --- | --- |
| 0 | `GET /app` | JWT | 200 | — | The four expected permissions, no Administration |
| 0 | `GET /app/installations` | JWT | 200 | — | Still two installations. `podsterdev` (`all`): the four. **The test account (`selected`): `contents: read, metadata: read, pull_requests: write`, without `repository_creation`** |
| Tokens (clean-up mode) | `POST /app/installations/{podsterdev}/access_tokens` | JWT | 201 | — | T_dest has the four, `all` |
| Tokens (clean-up mode) | `POST /app/installations/{test account}/access_tokens` | JWT | 201 | — | **T_src still has only the three**, `selected` |

So GitHub doesn't show the permission on the test account's installation, either in the installation record or in a freshly minted token. No fork call was made, no write was made, and the private run wasn't started. The runner wasn't changed to get around the check.

Not verified: why the permission doesn't appear. It could be that the request wasn't accepted on that installation, or was accepted on a different account. It could also be that GitHub doesn't grant Repository creation to an installation limited to selected repositories. That last one is a guess and wasn't checked. Checking it would mean changing the installation to all repositories, which the plan's stop rules forbid ("wider reach on the user's side").

## Clean-up

Nothing was created in either run: the first run's fork calls were refused, the rerun stopped before any write, and the fixture made no writes. Checked after the 2026-12-01 rerun, with `GET`:

- `podsterdev/e1-fork-public-<date>` and `podsterdev/e1-fork-private-<date>`: both `404`;
- no repository in `podsterdev` named `e1-fork-*`;
- `<public>` and `<private>`: 0 pull requests in any state, 0 forks.

The test App, its two installations and the two test repositories stay for the owner to delete, as the plan's "Afterwards" says.

## What went wrong, or differs from the plan

- The plan says results go in `spikes/existing-repo-e1/`; the builder's brief put them here and the runner in `spikes/spike-e1/`.
- The test account is an organization, not a personal account; the plan allows "the two throwaway repositories or the test organization".
- Nothing else: no guard refusal, no unexpected status before step 1.
