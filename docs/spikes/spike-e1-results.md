# Spike E1 results: forking a user's repository by App

**Run 2026-11-30 to 2026-12-01** (first run 16:00 Pacific on 2026-11-30; third rerun 02:57 Pacific on 2026-12-01), against `main` at `f95a68f15285b88dab19a43f6993cd6fe9cdb879`, following [spike-e1-plan.md](spike-e1-plan.md) for [Use an existing GitHub repository](../spec/EXISTING-REPO.md) (issue 741). The runner is [`spikes/spike-e1/run.mjs`](../../spikes/spike-e1/run.mjs); it holds no IDs or names and reads them from the wizard's `~/.podster/existing-repo-e1/`.

**Final result (third rerun, 2026-12-01, with Contents read, Metadata read, Pull requests write and Repository creation write, no Administration):**

- **Public source: pass.** **T_dest**, the `podsterdev` installation's token, makes the fork (`202`); T_src is refused (`403`). **T_src** opens the cross-fork pull request (`201`) as the App's bot, and closes it.
- **Private source: stop at step 1.** The fork call fails with both tokens: T_src gets `403`, and T_dest gets `404`. Nothing was created.

How it got there: the first run (2026-11-30), with only the three planned permissions, stopped at step 1 of the public run. Both tokens were refused, and GitHub named `administration=write,contents=read` or `contents=read,repository_creation=write`. The owner added Repository creation write. Reruns 1 and 2 stopped at preflight because the test account's installation hadn't taken the new permission yet. Rerun 3 is the [final result](#third-rerun-2026-12-01-public-passes-private-stops). No permission or token was widened beyond what the owner approved.

Names are redacted: the test account is `<test-owner>`, the sources `<public>` and `<private>`, and installation IDs are left out.

## First run, 2026-11-30: the calls

This table comes from an **earlier version of the runner that expected only the three planned permissions** (Contents read, Metadata read, Pull requests write). All the calls are from the first public run, in order. "Accepted" is GitHub's `X-Accepted-GitHub-Permissions` response header.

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

## First run against the plan

| Plan item | Result |
| --- | --- |
| Preflight | Pass: the App, both installations, the source and `podsterdev`'s plan are as the plan needs |
| Step 1, fork `202` with one of the two tokens | **Stop:** `403` with both; the header names `administration=write` or `repository_creation=write`, each beyond the three |
| Steps 2 to 5 | Not run |
| Private run | Not run: the plan runs it only after the public run passes. `podsterdev` does read `team`, so the plan's precondition for it holds |
| Clean-up leaves nothing behind | Pass: nothing was made (checked below) |

## What the first run meant for EXISTING-REPO.md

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

### Third rerun, 2026-12-01: public passes, private stops

The owner accepted Repository creation write on the test account's own installation. The runner was started again at 02:57 Pacific (10:57 UTC). Preflight passed: the App, both installations and both fresh tokens hold exactly Contents read, Metadata read, Pull requests write and Repository creation write, with no Administration. `podsterdev`'s plan read `team`.

#### Public source: pass

| Step | Call | Token | Status | Accepted | What it showed |
| --- | --- | --- | --- | --- | --- |
| 0 | `GET /repos/<public>` | T_src | 200 | `metadata=read` | `main`, public, `allow_forking: true` |
| 1 | `POST /repos/<public>/forks` | T_src | 403 | `administration=write,contents=read; contents=read,repository_creation=write` | "Resource not accessible by integration" |
| 1 | `POST /repos/<public>/forks` | **T_dest** | **202** | `administration=write,contents=read; contents=read,repository_creation=write` | Fork created as `podsterdev/e1-fork-public-<date>` |
| 1 | `GET` fork, `GET` fork branch `main` (poll) | T_dest | 200, 200 | `metadata=read`, `contents=read` | Readable after **2 seconds**, on the first poll |
| 2 | `GET /repos/podsterdev/e1-fork-public-<date>` | T_dest | 200 | `metadata=read` | `fork: true`; `parent.id` and `source.id` equal the source's ID; `private: false`, `visibility: public`; owner `podsterdev` |
| 3.1 | `PUT /repos/<public>/contents/e1-upstream-<n>.md` | Fixture | 201 | — | One upstream commit |
| 3.2 | `POST …/merge-upstream` | T_dest | 403 | `contents=write` | Expected, not a stop |
| 3.2 | `POST …/merge-upstream` | Fixture | 200 | — | `merge_type: fast-forward` |
| 3.3 | `GET …/branches/main` | T_dest | 200 | `contents=read` | Fork head is the upstream commit |
| 4.1 | `POST …/git/refs` (`podster/pr/e1-<n>`), `PUT …/contents/e1-change-<n>.md` | Fixture | 201, 201 | — | Branch and one commit on the fork |
| 4.2 | `POST /repos/<public>/pulls` | **T_src** | **201** | `pull_requests=write` | Pull request opened |
| 4.3 | `GET /repos/<public>/pulls/{n}` | T_src | 200 | `pull_requests=read; contents=read` | Author is `<slug>[bot]` (type `Bot`); `head.repo` is the fork; `head.sha` is the 4.1 commit; `maintainer_can_modify: false` |
| 4.4 | `PATCH /repos/<public>/pulls/{n}` `{"state": "closed"}` | T_src | 200 | `pull_requests=write` | Closed |
| 5 | `DELETE /repos/podsterdev/e1-fork-public-<date>` | T_dest | 403 | `administration=write` | Expected, not a stop |
| 5 | `DELETE` the fork | Fixture | 204 | — | Removed; `GET` then 404 with both fixture and T_dest |

#### Private source: stop at step 1

| Step | Call | Token | Status | Accepted | What it showed |
| --- | --- | --- | --- | --- | --- |
| 0 | `GET /repos/<private>` | T_src | 200 | `metadata=read` | `main`, `private: true`, `allow_forking: true` |
| 0 | `GET /repos/podsterdev/e1-fork-private-<date>` | T_dest | 404 | `metadata=read` | No fork before the run |
| 1 | `POST /repos/<private>/forks` | T_src | **403** | `administration=write,contents=read; contents=read,repository_creation=write` | "Resource not accessible by integration" |
| 1 | `POST /repos/<private>/forks` | T_dest | **404** | `administration=write,contents=read; contents=read,repository_creation=write` | "Not Found" |

Under the plan's stop rule ("the fork needs more"), the private run stopped here, and steps 2 to 5 didn't run. Nothing was created.

#### What the third rerun means

- **Public repositories: forking works with Contents read and Repository creation write, and no Administration.** **T_dest**, the `podsterdev` installation's token, makes the call. T_src gets a 403 even though it holds the same permissions. Opening the cross-fork pull request works with **T_src** and Pull requests write alone, and it's authored by the App's bot.
- **Private repositories: no installation token can make the call.** T_src can read the source but can't create in `podsterdev`, so it gets a 403. T_dest can create in `podsterdev`, but its installation doesn't reach a private repository in another account, so it gets a 404. For the public source the 404 didn't arise, because anyone can read a public repository. This reading fits the statuses, but it's inferred and wasn't tested further. What might work isn't tested and isn't allowed by this plan: a user-to-server token, which acts as a person who can read the source and create in `podsterdev`, or the Administration write fallback. Either goes back to the owner ([question 3](../spec/EXISTING-REPO.md#11-questions-for-the-owner)).
- **For EXISTING-REPO.md section 6:** the upstream App needs **Repository creation write** in addition to the three permissions, and the fork call is made with the `podsterdev` installation's token. Whether the user's installation also needs Repository creation wasn't isolated, because the plan required matching installations. As tested, the user would be asked for it too.
- **Sync and delete** need Contents write and Administration write respectively, according to the `X-Accepted-GitHub-Permissions` header on their `403`s. Those permissions weren't tested, since the App doesn't hold them. The design already gives them to the merge App and to an existing `podsterdev` App.
- **The private case on Team is unproven.** The plan reads `team`, but the fork wasn't made, so section 2's private-fork facts and private-fork visibility remain untested.

The fixture's upstream commit, a one-line file `e1-upstream-<n>.md`, stays on `<public>`'s default branch. That repository is throwaway and is the owner's to delete.

## Clean-up

Checked after the third rerun, by hand, with read-only `gh api` GETs under the owner's `gh` sign-in, not with `run.mjs`. The calls were `GET /repos/podsterdev/e1-fork-<kind>-<date>`, the `podsterdev` repository list, and each source's `pulls?state=all` and `forks`:

- `podsterdev/e1-fork-public-<date>` and `podsterdev/e1-fork-private-<date>`: both `404`. The public fork was deleted by the fixture with `204`.
- No repository in `podsterdev` named `e1-fork-*`.
- `<public>`: 0 open pull requests, and the one spike pull request is closed. 0 forks.
- `<private>`: 0 pull requests, 0 forks.

The test App, its two installations and the two test repositories stay for the owner to delete, as the plan's "Afterwards" says.

## What went wrong, or differs from the plan

- The plan says results go in `spikes/existing-repo-e1/`; the builder's brief put them here and the runner in `spikes/spike-e1/`.
- The test account is an organization, not a personal account; the plan allows "the two throwaway repositories or the test organization".
- Reruns 1 and 2 stopped at preflight on the test account's installation, as described above.
- No guard refusal in any run.

## E1c, 2026-12-01: which installation forks, and which opens the pull request

**Approved by the owner in chat on 2026-12-01** ("Yes, run E1c"), for exactly these writes: create one public repository with a README in the test organization, fork it into `podsterdev` with T_dest, try a pull request with T_src, and delete both. The run used [`spikes/spike-e1/run-e1c.mjs`](../../spikes/spike-e1/run-e1c.mjs), whose guard allows only those writes. It started at 03:33 Pacific (11:33 UTC), against `main` at `ff6704e6e833c57fe51860d3a90df64483dd8c37`, with the App unchanged from the third rerun: Contents read, Metadata read, Pull requests write and Repository creation write on both installations.

**Headline: T_dest forked a public repository that the test account's installation doesn't cover (`202`), but T_src couldn't open the pull request on it (`403`, `pull_requests=write`).** So forking a public repository doesn't need the user's installation on that repository, and opening the pull request does.

The source is `<e1c-source>`, a new public repository in `<test-owner>`. It was deliberately **not** added to the App's installation there, which stays on the two selected repositories.

| Step | Call | Token | Status | Accepted | What it showed |
| --- | --- | --- | --- | --- | --- |
| 0 | `GET` source and fork names | Fixture | 404, 404 | — | Neither existed |
| 1 | `POST /orgs/<test-owner>/repos` (`auto_init`, public) | Fixture | 201 | — | Source created, `private: false` |
| 1 | `GET /repos/<e1c-source>` | T_src | 200 | `metadata=read` | Readable, as any public repository is |
| 1 | `GET /installation/repositories` | T_src | 200 | `allows_permissionless_access=true` | 2 repositories, **not including the source** |
| 2 | `POST /repos/<e1c-source>/forks` | **T_dest** | **202** | `administration=write,contents=read; contents=read,repository_creation=write` | Fork `podsterdev/e1c-fork-public-<date>` |
| 2 | `GET` the fork and its default branch | T_dest | 200, 200 | — | Readable after 2 seconds. `fork: true`; `parent.id` and `source.id` equal the source's ID; `private: false`, `visibility: public`; owner `podsterdev` |
| 3 | `POST …/git/refs`, `PUT …/contents/e1c-change-<n>.md` on the fork | Fixture | 201, 201 | — | Branch `podster/pr/e1c-<n>` with one commit |
| 3 | `POST /repos/<e1c-source>/pulls` | **T_src** | **403** | `pull_requests=write` | "Resource not accessible by integration". No pull request was made |
| Clean-up | `DELETE` fork, then source | Fixture | 204, 204 | — | Then `GET` on each: 404, 404 |

### What E1c means

- **Forking a public repository is the `podsterdev` installation's call,** and it doesn't need the user's installation to cover that repository. The App that forks needs Contents read plus Repository creation write, or Contents read plus Administration write, on `podsterdev`.
- **Opening the pull request needs the user's installation on that exact repository,** with Pull requests write. The `403` names `pull_requests=write`, which T_src holds, so it's the installation's repository list that's missing, not a permission.
- **Caveat: the test App is still installed on the test organization,** on two other repositories. So E1c shows the fork doesn't need the source repository in the user's installation. It doesn't show that an App with **no** installation on the user's account can fork, and GitHub's docs say it must be installed on both sides. That's owed before the split in [EXISTING-REPO.md section 6](../spec/EXISTING-REPO.md#6-permissions) is relied on (section 10, E1d).
- **Not tested:** forking with any App other than the test App; Administration write instead of Repository creation write; a private source.

### Clean-up

The runner deleted the fork, then the source, with the fixture (`204` each), and confirmed both with `GET` (`404` each). Afterwards, by hand, read-only `gh api` GETs under the owner's sign-in confirmed both names answer `404` and that `podsterdev` has no repository named `e1c-fork-*`. E1c created nothing else, and the test App and its installations were left unchanged.
