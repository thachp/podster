# Issue 951 staging check

This is the staging check that [PR 971](https://github.com/thachp/podster/pull/971) still owed for [issue 951](https://github.com/thachp/podster/issues/951). It covers "Merge when approved" in a same-branch room and in a room with a separate Release branch, released before and after the merge is confirmed.

- **Date:** 2026-12-05, 05:29 to 06:36 UTC.
- **Staging:** `gateway-staging.podster.dev` and `app-staging.podster.dev`. PR 971 merged as `772cf6bd`. This run didn't read the deployed version itself, but staging answered both new pieces of PR 971: the `merge_not_confirmed` code and `details.reason` on `release_candidate_stale`. So the fix is deployed.
- **Owner approval:** given in chat on 2026-12-05 ("yes, run the #951 staging check"). It covered one throwaway repository in `podsterdev`.
- **People and agents:** three test people from staging's test sign-up and one coding agent made under the owner. Nobody's real session was used.
  - owner `per_e2e_7d22f2da76e1485784392a58acc3856b`
  - admin `per_e2e_9ac3b26349ad48399690ffe098581c41`, with merge and deploy grants
  - member `per_e2e_9b887fc395e14a42ae9b4e8f9cd05872`, a person with the `member` role and a deploy grant
  - coder `agt_e23a7455d4b245ca9d31198e5789c907`, with push and deploy grants
- **Room:** `ws_5e95e0c4406046d9ae8ffc5e7617eefd` in the test organization `org_e6efddbc24ac4af581020ee0be2dfc21`. It was public, with person review on, release on and "Merge when approved" switched on by the owner. The workspace read `merge_when_approved: true`.
- **GitHub:** Podster's provisioning App made one throwaway public repository for the room, `podsterdev/e2e-m6-c951-202612050529-d7f7` (ID 1484335748). **It was deleted at the end** with `gh repo delete`, and a read then answered 404. Nothing else on GitHub was written.
- **Script:** a one-off script built on `e2e/m6-release-run.mjs`, the same base as the #835 R6 run. It isn't committed. Every task was approved by the admin, a person with a merge grant who doesn't control the coder. With "Merge when approved" on, that approval asked for the merge. No test called `mergeTask`. Every merge below was requested by the admin's approval (`merge_requested_by` = the admin). The output carried IDs, states and codes only.

## Results

| Check | Result | IDs and what was seen |
| --- | --- | --- |
| **1a.** Same branch: a request before the merge is confirmed | **PASS** | Task `tsk_8347923ee6cb4719b70e7b27b7e9adfd` (PR 1, head `72f47c14`). The admin approved it. Straight after, the admin's task-form request answered **409 `merge_not_confirmed`**. A read right after that showed `merge_state` `requested`. The agent's `deploy_release` straight after was refused `merge_not_confirmed` too. The room listed 0 releases before and 0 after, so nothing was written. The merge was then confirmed as `ef00ac66`. The race was won on the first try. |
| **1b.** Same branch: a request after the merge is confirmed | **PASS** | `release-candidate` read sha `ef00ac66` (the confirmed merge), state `ready` and `task_id` = the task. The request for `ef00ac66` was accepted as `rel_2376ab06ad8b44fe900733513e87a6a8`, `awaiting_approval`, at `ef00ac66`. |
| **1c.** Nothing deploys without approval; after approval the right commit is served | **PASS** | After 60 s with no approval, the release was still `awaiting_approval`, and the app host's marker answered 404. The owner then approved it, and it was served in 93 s. The live marker (`/.well-known/podster-release.json`) named `rel_2376ab06…` at `ef00ac66`. |
| **3.** A stale or unrelated commit is still refused | **PASS** | Same branch. "older" `tsk_ce7e4398b3e64d1292c3ec2ef8ca0c91` merged on approval as `0420b941`, then "newer" `tsk_ef0e02974c5c4533a0c4ca2514191f39` as `27051a3b`. Four requests were made:<ul><li>The older merge got 409 `release_candidate_stale`, with `details.reason` `newer_build` and `details.candidate_sha` `27051a3b`.</li><li>The newer task naming the older task's merge got 409 `commit_not_releasable`.</li><li>The newer task naming a random 40-hex sha got 409 `commit_not_releasable`.</li><li>The agent's `deploy_release` of the older merge was refused `release_candidate_stale`.</li></ul>The release count stayed at 1, and the live marker still named `rel_2376ab06…`. |
| **2.** Setup: switch to a separate Release branch | **PASS** | The same room was switched to `release_branch` `release-39d877` (configuration version 2). `branches_state` read `ready` after 16 s. The branch started at `27051a3b`, the Preview head. |
| **2a.** Separate branch: a merge on approval gets `not_promoted` | **PASS** | Task `tsk_e982c20aa943447798ad568fc4a7d5ed` (PR 4) was approved. A request straight after got 409 `merge_not_confirmed` here too. The merge was confirmed as `9afb1604`. The candidate stayed `27051a3b` (the Release branch), with `preview_sha` `9afb1604`. A request for `9afb1604` got **409 `release_candidate_stale`, with `details.reason` `not_promoted`**. The details' keys were `candidate_sha` and `reason`, with no branch name. The agent's `deploy_release` was refused `release_candidate_stale`. Nothing was written (1 release before and after). |
| **2b.** Promote, then the promoted head is releasable | **PASS** | Promotion `prm_04d8f631a3054b53acb5cdfa39ee428a` (PR 5) merged in 16 s as `6cfa37c0`, and the candidate became `6cfa37c0`, `ready`. The task's own merge `9afb1604` then answered `release_candidate_stale` with reason `newer_build`, as the PR describes. A candidate-form request for `6cfa37c0` was accepted as `rel_968c606967484a7d97e1a979b741a0b4`, `awaiting_approval`. |
| **2c.** The promoted head is served once approved | **PASS** | The owner approved `rel_968c6069…`. It waited 55 min for the room's upload slot, because the base release and the first preview had used the hour's two uploads. It was then served, and the live marker named it at `6cfa37c0`. |
| **2-web.** Ship's panel in a browser, as a test person (first attempt) | **FAIL (harness)** | The member's Ship page offered "Release to customers" correctly, as a screenshot the script took showed. The script clicked it once, before the page had hydrated, so the dialog never opened and the "Ask to release" click timed out. No request was sent. This was a script fault, not Podster's: the redo opened the dialog on its first click. |
| **2-web (redo).** Ship's panel in a browser, as a test person | **PASS** | Task `tsk_79ed13b9242042998539453fac8b276c` (PR 6) was approved and merged on approval as `cc290da4`. It was left unpromoted. Its API request got 409 `release_candidate_stale` `not_promoted`. The owner made a task preview of it, `rel_696e579853ac4e9da8796b9573927efc`, served as build `bld_00115018` once an upload slot was free. Headless Chromium then ran with only the member's own session cookie. On `/w/ws_5e95…/ship`, it clicked "Release to customers" and then "Ask to release". The browser's `POST …/releases` answered 409 `release_candidate_stale`, reason `not_promoted`. The panel read: "Not published. This build isn't on the release branch yet. Customers get only what's on the release branch. **To release this, promote it to the release branch first.** Nothing was published, and customers keep what they have." Its only button was Dismiss. **The page had no "Release the newest instead" button.** |

Every check passed. The only failure was the harness fault in the first browser attempt, and the redo passed.

## Notes

- **No Podster bug was found.** Every code, reason and outcome matched PR 971 and RELEASE-BRANCHES.md 3.1.
- **Why the browser check used a member:** for the owner and admins of a separate-branch room, Ship releases only the Release branch's head (the candidate form), which can't be `not_promoted`. Ship sends a task-form request, the one that can get `not_promoted`, only to a person who doesn't manage release, so a member with a deploy grant was used. Such a person can't read the release configuration, so the panel says "the release branch" in place of the branch's name. That's what `notPublished` does when no branch is known.
- **How the redo ran:** the first browser attempt failed after the first promotion. A new unpromoted merge and a new preview were needed in the same room, because only one repository was approved. The redo was started inside the still-running script process, through Node's inspector on localhost, while check 2c waited for its upload slot. It used the same test sessions, and the room's clean-up waited for it to finish. Nothing outside the test people's own sessions was used.
- **Things the architect may want to look at:** these weren't checked further and aren't recorded as bugs.
  - In the member's view of the separate-branch room, step 1 ("Approved, not live yet") still listed tasks that release r2 (the promotion) already carried. These were preview-1, newer, older and base. The member can't read promotions, so Ship can't place those tasks on the Release branch.
  - The History rows showed r2 at 5:36 AM and r1 at 6:31 AM. Those look like the asked-for time for r2 and the replaced time for r1, not each release's served time.
- **Uploads:** the room's two uploads an hour shaped the run. Check 2c and the redo's preview each waited about 55 minutes.

## Clean-up

- No release was left `awaiting_approval`, so none needed declining.
- Release was switched off (200).
- The owner deleted the room (200 `deleted`), and the room then read 404 `workspace_not_found`. Deleting the room ended its grants.
- The agent was disconnected, and all three test sessions were signed out.
- The repository was deleted, and GitHub answered 404.
- The test organization was left, as other staging runs leave theirs.

## Not covered

- The UI's "Confirming merge" row in Ship's step 1 wasn't looked at. The window between approval and confirmation was about 14 s.
- A merge ending `outcome_unknown` (`head_unknown`) couldn't be made to happen on real GitHub.
- The `merge_not_confirmed` panel wasn't checked in a browser. It was checked through the API only.
- There were no screen reader or accessibility checks.
