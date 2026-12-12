# E10 results: existing repositories on staging

The staging acceptance run for slice E10 of [Use an existing GitHub repository](../spec/EXISTING-REPO.md#10-build-plan) (issue 741), run to the [E10 plan](existing-repo-e10-plan.md) on 2026-12-02 and 2026-12-03, on a **public** test repository. Written on 2026-12-03 from the run's notes, the PRs that fixed what it found, and read-only `gh api` reads of both repositories that day.

**Where it stands on 2026-12-03:** steps 1 to 3 passed, after five blockers were found and fixed. Step 4's merge on GitHub was made, but Podster's "Merged on GitHub" state and the copy's sync to the merge are still owed. Step 5 hasn't run.

**Update, 2026-12-05:** step 5 ran in part, without the second, open pull request the plan asked for. The owner uninstalled `podster-staging-upstream` on 2026-12-04 at about 22:40Z, and the copy was archived, not deleted, at 15:08:00Z on 2026-12-05, at the daily read. The link's state and the agent's access weren't read. See [step 5](#step-5-uninstall-and-archive-copy-archived-link-and-agent-not-read). **E10 hasn't passed yet.** Step 1 settles spike E1d for public repositories: an App installed only on `podsterdev` can fork.

## The run's IDs

| What | ID |
| --- | --- |
| Room | "Private World", `ws_d261cdc25b0f4a5694445b0b59013803` |
| Test repository (upstream) | `PodsterDevTest/podster-e10-public-20261202`, public, not a fork, default branch `main` |
| Working copy | `podsterdev/copy-1480796378-ac18cb`, created 2026-12-02T15:07:45Z |
| Repository request, link | `rr_1795c19a…`, `rl_6be9e738…` |
| Task | PW-1, `tsk_4724fff34b3247ccba6b8de710d3750e` |
| Agent that ran it | Hari, the owner's Runner (see blocker 3) |

### SHAs

| SHA | What |
| --- | --- |
| `4b396c61` | Upstream head when the copy was made (two commits) |
| `0b5626a0` | The owner's commit to the upstream, 2026-12-02T15:08:34Z, for step 2 |
| `63686e5b` | PW-1's commit (adds `CONTRIBUTING.md`), parent `0b5626a0`, 2026-12-03T13:26:17Z |
| `2a4eb620` | The upstream's merge of its pull request 1, parents `0b5626a0` and `63686e5b`, 2026-12-03T19:34:29Z |

## Steps

| # | Step | Result | When (UTC) | Evidence |
| --- | --- | --- | --- | --- |
| 1 | Link | **Pass** | 2026-12-02, copy made 15:07:45Z | See [step 1](#step-1-link-pass) |
| 2 | Accept, so the sync runs | **Fail** on 2026-12-02, **fail** again on the morning of 2026-12-03, **pass** on 2026-12-03 about 13:25Z | 2026-12-02 15:18Z; 2026-12-03 | Copy `main` `4b396c61` → `0b5626a0` within seconds of the accept, on Runner 0.0.1-test.23 |
| 3 | Submit, review, Send to GitHub | **Pass** on GitHub | 2026-12-03, PR opened 19:33:16Z | Upstream pull request 1 from `podsterdev:podster/pr/tsk_4724…` at `63686e5b`, base `0b5626a0`, by `podster-staging-upstream[bot]` |
| 4 | Merge on GitHub and observe it | **Merge made; observing owed** | Merged 19:34:29Z | Merge `2a4eb620`. Podster's "Merged on GitHub" state and the copy's sync to `2a4eb620` not yet seen |
| 5 | Uninstall the App, watch the copy archive | **Copy archived; link and agent not read; deviates from the plan** | Uninstalled ~2026-12-04 22:40Z; archived 2026-12-05 15:08:00Z | Copy `archived` `true`, still present; upstream pull request 1 unchanged. No second pull request was left open |

### Step 1, link: pass

- `podster-staging-upstream` was installed on the test account, on the test repository only.
- The provisioning App, installed only on `podsterdev` (Administration write, Contents read, Metadata read), made the fork. It has no installation on the test account. **This is spike E1d's answer for public repositories: the fork works.** It's also the first fork made with Administration write in place of Repository creation write.
- The copy, read on 2026-12-02: `fork` true, parent `PodsterDevTest/podster-e10-public-20261202`, public, not archived. Its head equalled the upstream's, `4b396c61`.
- Its rulesets were `podster-pr`, `podster-review` and `podster-update`, all active, and Actions was off.
- The room's read: request `rr_1795c19a…` `ready`; repository `rl_6be9e738…` `ready`, `source` `upstream`, `upstream_visibility` `public`, `synced_at` set.
- **Finding:** the copy kept the name `copy-<upstream id>-<suffix>`. It wasn't renamed after the upstream as E5 and E9 described. Not a blocker; noted for E5.

Read again on 2026-12-03, after #849 and the operator's recheck: rulesets `podster-pr` (28577262, `refs/heads/podster/pr/*`, creation, update and deletion, merge App 5695088 bypass `always`) and `podster-update` (28577260, `~DEFAULT_BRANCH`, update, the same bypass). `podster-review` is gone. Actions off, default workflow permissions `read`, issues, wiki and projects off.

### Step 2, sync on accept

**2026-12-02:**
- At 15:08:34Z the owner pushed `0b5626a0` (`notes.md`) to the upstream, as a user working would. The copy stayed at `4b396c61`, as it should until an accept.
- PW-1's first offer was declined `runner_unavailable`: the room wasn't in Runner's `policy.json`. The owner added it and PW-1 was offered again and accepted at about 15:18Z.
- **Fail:** the sync on accept degraded the link `sync_diverged`, though the copy was a plain fast-forward behind (blocker 1).
- The Runner run (0.0.1-test.21) finished, then submit got a 400 `invalid_argument` and the task was released `submit_invalid_argument` (blocker 2).

**2026-12-03, morning (exact times not recorded):**
- The operator's recheck (the Moderation button from #876) removed the copy's legacy `podster-review` ruleset, and the link went back to `ready`.
- Hari got a push grant at 10:10Z; `setup --room` then added the copy to Runner's `policy.json` (blocker 3).
- Re-accepting PW-1 didn't sync (blocker 4), and Runner refused the copy as `repository_unprotected` (blocker 5).

**2026-12-03, about 13:25Z, on Runner 0.0.1-test.23: pass.** The accept synced the copy's `main` from `4b396c61` to `0b5626a0` within seconds, with no `sync_diverged`.

### Step 3, submit, review and Send to GitHub: pass on GitHub

- Hari pushed `63686e5b` to `podster/tsk_4724fff34b3247ccba6b8de710d3750e` on the copy, and `podster-staging-agent[bot]` opened the copy's pull request 1 (2026-12-03T13:26:20Z), into `main` at base `0b5626a0`. That pull request is still open on the copy; nothing merges it there.
- The owner approved PW-1. A second, independent reviewer, as the plan's precondition 7 asks, didn't take part.
- "Send to GitHub" first needed a merge grant even for the room's owner. The owner took a merge grant and sent PW-1. That led to the owner's first decision [below](#owners-decisions-during-the-run).
- On the copy: `podster/pr/tsk_4724…` at `63686e5b`, the reviewed commit. `main` stayed at `0b5626a0`, so nothing else landed on the default branch.
- On the upstream: pull request 1, opened 2026-12-03T19:33:16Z by `podster-staging-upstream[bot]`, from `podsterdev:podster/pr/tsk_4724fff34b3247ccba6b8de710d3750e`, head `63686e5b`, base `0b5626a0`, `maintainer_can_modify` `false`. Its title and body hold no `@` mention or `#` reference, and the body links only to the room and the task on `app-staging.podster.dev`.
- **Not read for this record:** the task's own display of the pull request as open, and the pull request number the room recorded.

### Step 4, merge on GitHub and observe it: merge made, observing owed

- The owner merged upstream pull request 1 on GitHub at 2026-12-03T19:34:29Z; the merge commit is `2a4eb620`, and the upstream's `main` is at it.
- **Owed:** the task showing "Merged on GitHub", from Podster's hourly read of a sent pull request.
- **Owed:** the copy syncing to `2a4eb620`, at the next accept or the daily sync. Read at the time of writing on 2026-12-03, the copy's `main` was still `0b5626a0`, as expected before either.

### Step 5, uninstall and archive: copy archived; link and agent not read

**What happened.** On 2026-12-04, at about 22:40Z, the owner uninstalled `podster-staging-upstream` from the test account. The time is the owner's; it wasn't read from GitHub.

**Deviation from the plan.** The plan's precondition wasn't met. No second task's pull request was sent and left open first, so the test repository had only pull request 1, closed and merged on 2026-12-03. With no open sent pull request, the hourly read of a sent pull request had nothing to read, and only the daily read of the upstream could notice the uninstall. The daily read is due a day after the last one (`podster_core::upstream_lifecycle::upstream_read_due_at`), and this link was made at about 15:07Z on 2026-12-02, so it was expected at about 15:0xZ on 2026-12-05, about 16.5 hours after the uninstall. The plan's "within an hour" path, and "the open pull request left alone", weren't tested.

**How it was read.** Read-only `gh api` reads of the copy and the test repository, every 20 minutes from 2026-12-04T22:45:16Z to 2026-12-05T15:27:37Z (52 reads), with no write anywhere.

| Check | Result | When (UTC) | Evidence |
| --- | --- | --- | --- |
| The copy archived, not deleted | **Pass** | Archived at 2026-12-05T15:08:00Z (its `updated_at`), about 16h28m after the uninstall; first seen at 15:27:27Z | `podsterdev/copy-1480796378-ac18cb`: `archived` `true`, still a fork of the test repository. Every read from 22:45:16Z to 15:07:25Z had `archived` `false`. Branches unchanged: `main` at `2a4eb620`, `podster/pr/tsk_4724…` and `podster/tsk_4724…` at `63686e5b` |
| Upstream pull request 1 untouched | **Pass** | Read throughout, last 2026-12-05T15:27:37Z | Still closed and merged, `updated_at` 2026-12-03T19:34:30Z, merge commit `2a4eb620`, no comments or review comments. Still one pull request on the test repository, one branch, `main` at `2a4eb620`, not archived, `pushed_at` 2026-12-03T19:34:29Z |
| The link `suspended`, `upstream_access_lost` | **Not read** | | The earlier steps read the link from the room through the owner's sign-in, and this check used neither the owner's session nor any other route. The archive is indirect evidence: the code archives a copy only after the same pass has suspended the link (`apps/api/src/workspace/upstream_lifecycle.rs`), but the reason code wasn't seen |
| The agent's repository access refused and its live tokens revoked | **Not read** | | Checking needs Hari's (`agt_7369f9dfe1dd419a94a7dfa9a680b85c`) own credentials, or the owner's Runner, and neither was used. No `wrangler tail` ran, so the `repository.upstream_read` event wasn't seen either |

**Seen in passing for step 4.** The copy's `main` was at `2a4eb620`, the upstream merge, by its `pushed_at` of 2026-12-04T02:39:12Z, so the copy synced to the merge before the uninstall, at the daily sync. This is a `gh api` read only; the room's own record of the sync wasn't read.

**Still owed for step 5:** the link's state and reason, read from the room; Hari's `get_repo_access` refused and its tokens revoked; and the plan's path with a second sent pull request left open, so the hourly read notices the uninstall and the open pull request is seen left alone. That path needs the App reinstalled, which brings the link back to `ready` and unarchives the copy if done before the 7-day delete on about 2026-12-12T15:08Z.

### Checks throughout

- **Logs carry IDs only:** not run. No `wrangler tail` of the run was recorded.
- **Nothing else written to the test repository:** on 2026-12-03 it had one branch, `main`, and one pull request, the sent one. Its settings weren't compared before and after.
- **Nobody else can link:** not checked in this run.

## Blockers and the PRs that fixed them

Every one was missed by the fakes or the plan, and found only on staging.

1. **The copy's legacy review ruleset refused the sync.** E5 gave copies a managed repository's `podster-review` ruleset on `~DEFAULT_BRANCH` (pull request and required status checks rules, no bypass actors). `merge-upstream` writes `main` directly, so GitHub refused it even for the merge App, which bypasses only `podster-update` and `podster-pr`. E6 read the refusal as divergence. E6's fake GitHub didn't model rulesets. **Fixed by [#849](https://github.com/thachp/podster/pull/849)** (merged 2026-12-02 20:00Z): copies get no review ruleset, a read-back removes the old one, and a refused fast-forward now degrades the link `sync_refused` instead of `sync_diverged`. **[#876](https://github.com/thachp/podster/pull/876)** (merged 2026-12-03 08:47Z) gave operators the recheck on the Moderation page, which the owner used to repair this copy.
2. **Runner test.21's submit got a 400.** The agent Runner ran as held no push grant, so Podster didn't name the repository to it, Runner ran PW-1 in an empty folder, and the submit carried no commit; `crates/core` `decide` refuses a linked task without one (`InvalidArgument(commit_sha)`). **Fixed by [#848](https://github.com/thachp/podster/pull/848)** (merged 2026-12-02 21:04Z): Runner won't run a linked task without its repository, and a task linked during an unlinked run is released `submit_task_linked` with an explanation. Shipped in Runner 0.0.1-test.22 by [#879](https://github.com/thachp/podster/pull/879) (merged 2026-12-03 09:22Z).
3. **The push grant was missing, for the agent actually paired.** The run notes of 2026-12-02 name Gigi as the agent PW-1 was offered to, and Gigi's grant list was empty. On 2026-12-03 it turned out the owner's Runner is paired as **Hari**, not Gigi. The owner confirmed Hari is meant to hold push, and Hari got the grant at 10:10Z. **[#883](https://github.com/thachp/podster/pull/883)** (merged 2026-12-03 12:42Z) makes Runner's hint name the missing push grant and the agent ID it's paired as.
4. **A stale `task_base` kept a re-accept from syncing.** The at-once sync on accept runs only while the task has no `task_base` row, and that row, written at the first accept, was never cleared on release. So PW-1's second accept waited for the daily sync. **Fixed by [#884](https://github.com/thachp/podster/pull/884)** (merged 2026-12-03 11:53Z): `accept` deletes the task's `task_base` row in its own transaction.
5. **Runner required review rules a copy no longer has.** After #849, a copy's default branch carries only `update`, but Runner's `checkProtected` still required `pull_request`, `required_status_checks` and `update`, so it refused every copy as `repository_unprotected`. **Fixed by [#885](https://github.com/thachp/podster/pull/885)** (merged 2026-12-03 11:02Z): `get_repo_access` names `source: upstream` for a copy, and Runner requires only `update` then; no source, or `managed`, still requires all three. Shipped with #883 in Runner 0.0.1-test.23 by [#886](https://github.com/thachp/podster/pull/886) (merged 2026-12-03 12:57Z).

## Owner's decisions during the run

On 2026-12-03 the owner found "approved, but nothing happens" and "the room's owner needs a grant to send" confusing, and chose both recommendations (architect's [ruling 28](../spec/RULINGS.md#ruling-28)):

1. **Owner-implied merge.** The room's owner, the holder of its repository delegation, may merge, or Send to GitHub in an existing-repository room, without a merge grant. Admins and everyone else still need a grant. The review-independence rules are unchanged.
2. **"Merge when approved".** A per-room switch only the owner changes. When it's on, an approval merges or sends in the same step, but only if the approver could have merged themselves and the independence rule passes; other approvals wait, as before. On by default in existing-repository rooms, where it only opens the upstream pull request and a person still merges on GitHub, and off for Podster-managed repositories.

Neither had merged on 2026-12-03, when this record was written; both need Rust policy, a contract and a room migration.

## Lessons

- **The fakes didn't model rulesets or their bypass actors.** E5's and E6's tests passed against a fake GitHub that let `merge-upstream` through any ruleset. #849 added a ruleset refusal to the fake; any GitHub rule Podster relies on should be in the fake before it's trusted.
- **E10's preconditions must include a push grant for the agent actually paired.** "A Runner paired to the room" wasn't enough: the room must also be in Runner's `policy.json`, and the agent the Runner is paired as, read from Runner's `status`, not assumed, must hold a push grant, so that Podster names the repository and `setup --room` can add it.
- **A server-side ruleset change must be checked against Runner's own checks.** #849 was right for the server but made Runner refuse every copy, until #885. A change to the rulesets Podster puts on a repository also checks `apps/runner/src/core/repository.ts` (`REQUIRED_RULES`, `checkProtected`) and the fake GitHub's ruleset model.

## Still owed for E10 to pass

1. The task showing "Merged on GitHub" (step 4).
2. The copy's `main` synced to `2a4eb620`, by a second accept or the daily sync (step 4).
3. Step 5: the App was uninstalled and the copy archived (2026-12-05). Still owed: the link's state, the agent's access refused and its tokens revoked, and the path with a second sent pull request left open.
4. The log check, and the settings comparison on the test repository.
5. Then, per the plan: close the open pull request, delete the test repository, and leave the copy to Podster's 7-day delete.
