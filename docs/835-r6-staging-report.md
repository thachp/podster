# Issue 835, R6: release-branch acceptance tests on staging

Step R6 of [issue 835](https://github.com/thachp/podster/issues/835) (docs/spec/RELEASE-BRANCHES.md, section 8): the issue's acceptance tests, RB-01 to RB-06, run against staging with real GitHub.

- **Date:** 2026-12-04, 21:46 to 22:53 UTC.
- **Staging:** `gateway-staging.podster.dev`. `main` was at `172adc9f`, with R3, R4 and R5 merged and deployed, as the brief said. This run didn't read the deployed version itself. The R5 routes it used (`release-promotions`, `release-candidate/preview` and the candidate form of `requestRelease`) all answered, so R5 is deployed.
- **People and agents:** two test people from staging's test sign-up, an owner and an admin, and one coding agent made under the owner. Nobody's real session was used.
- **GitHub:** one throwaway public repository that Podster's provisioning App made for the room, `podsterdev/e2e-m6-r6-835-202612042146-8c45` (ID 1484044090). **It was deleted when the run ended** (`gh repo delete`, then a read answered 404). Nothing else on GitHub was written.
- **Room:** `ws_42fd19255e50498fbfe45c63c78fee95` in the test organization `org_7ffb5809f9634e5d9bbd1fd360aee30f`. It was made public, with person review on and release on. At the end, release was switched off and the owner deleted the room (`deleteWorkspace` answered 200 `deleted`). The agent was disconnected and both sessions were signed out. The test organization was left, as every staging run leaves its organization.
- **Script:** a one-off script built on `e2e/m6-release-run.mjs` (sign-up, repository, push, merge and marker helpers). It isn't committed. Its output carried IDs, states and reason codes only, and no token, cookie or label appears in its log.

## Results

| Test | Result | IDs and what was seen |
| --- | --- | --- |
| RB-03 Same-branch defaults release the head | **PASS** | Task `tsk_25efb133…` (base) merged as `de4d8827`. A task-form request by the admin, approved by the owner: release `rel_747290fc30054eb1a26865875b64aec6` was served in 93 s, and the live marker named it. |
| RB-01 Spanish then Khmer | **PASS** | Spanish-1 `tsk_5f13f907…` merged as `75168c42`, then Khmer-1 `tsk_8cfb8824…` as `377bae02`. The candidate was `377bae02`, `ready`, and both tasks were in `task_ids_since_live`. A request for Spanish-1 got 409 `release_candidate_stale`, with `details.candidate_sha` = `377bae02`. The agent's `deploy_release` for Spanish-1 was refused `release_candidate_stale`. A request for Khmer-1 was accepted: `rel_a69a510478bc4d2889e397489d0b94eb`. The live marker stayed on the base release. |
| RB-01 Khmer then Spanish | **PASS** | Khmer-2 `tsk_822c57d7…` merged as `8b166e90`. The approval of the older Khmer-1 release then **answered 200 with the release `failed`, `release_candidate_stale`**, not a 409 (see notes). Spanish-2 `tsk_056add77…` merged as `656fc2a6`. The candidate was `656fc2a6`, and all four Spanish and Khmer tasks were in `task_ids_since_live`. A request for Khmer-2 got 409 `release_candidate_stale`. A request for Spanish-2 was accepted (`rel_36ef685b10874788be4cd6af893d8b9b`), then declined to save the room's uploads. Its content went live later, in RB-02's promoted release. The live marker stayed on the base release. |
| RB-02 setup (R4) | **PASS** | `release_branch` was set to a fresh name. `branches_state` read `ready` after 21.5 s (configuration version 2). GitHub showed the branch at `656fc2a6`, the Preview head. The candidate then named the Release branch. |
| RB-02 A Preview build that wasn't promoted can't go live | **PASS** | Preview-1 `tsk_fcbe2313…` merged as `49cf43f0`, and the candidate stayed `656fc2a6`. Three requests were all refused `release_candidate_stale`: the task form, the candidate form naming `49cf43f0`, and the agent's `deploy_release`. The live marker didn't change. |
| RB-02 A promotion makes a new sha, which needs a new preview | **PASS** | Promotion `prm_363ffecce61e4aa397607dbd66f2ab78` (PR 7) merged in 21 s as `304c53fa`, a merge commit whose parents are `656fc2a6` and `49cf43f0`. The candidate became `304c53fa`, `ready`. "Preview the release candidate" made preview `rel_4f6b295d80944318b2c9670ae615f758` (task_id null), served with build `bld_25148484…`. |
| RB-02 A branch move between approval and publish | **PASS** | The candidate preview's publish, `rel_606197af89ba42888566ba5dbaf2d2ee` (from_preview, build bound), was approved. It waited in `uploading` because the room's two uploads for the hour were spent. Preview-2 `tsk_6f26c5cb…` then merged as `9c116b4f`, and promotion `prm_551f85d621bd42328e2cdbd65d1ba176` (PR 9) moved the Release branch to `604918c5`. A new publish of the old preview got 409 `release_candidate_stale`. When the upload slot came, 53 minutes later, `rel_606197af…` ended **`failed`, `release_candidate_stale`**. Nothing was published, and the marker still named the base release. |
| RB-02 The new head releases with its own approval | **PASS for the release, FAIL in the script's page check** | `rel_86b35412a3ed4caca4062fa373202cd1`, a candidate-form request for `604918c5` (no preview), was `awaiting_approval`, then approved. It was served when the next slot came, and the live marker named it at `604918c5`. The script then fetched `/spanish-1.html` from the live host and got **307**. That's almost certainly the content Worker's extensionless-HTML redirect (to `/spanish-1`), so the bug is in the script, not in Podster (see notes). A read-only GitHub compare afterwards confirmed that `604918c5` is `ahead` of every merge: base, Spanish-1, Khmer-1, Khmer-2, Spanish-2, Preview-1 and Preview-2. Its `site/` tree holds `spanish-1.html`, `spanish-2.html`, `khmer-1.html` and `khmer-2.html`. So the live release holds both Spanish and Khmer, though the pages weren't read from the host. |
| RB-04 Live content stays after a refused release | **PASS** | After every refusal above (RB-01 both orders, RB-02's refusals and the stale approved release), the live marker named the base release `rel_747290fc…` at `de4d8827`. |
| RB-05 Would-discard-live refusal, and rollback | **NOT SHOWN** | The script stopped the test because the check before it failed, and clean-up then deleted the room. Running it again needs a new room, which means a second managed repository. That's outside this run's approval (one repository), so nothing more was made. |
| RB-06 Release App can't read: `release_branch_unverified` | **NOT SHOWN** | The owner would have to narrow the release App's installation for the run (spec). That wasn't asked for, and it changes App settings. |

## Against the issue's three bullets

1. **Spanish and Khmer, either order:** shown. The newest candidate held both, and the older one was refused at request and at approval. The promoted release that went live descends from all four merges.
2. **Preview build not on the Release branch, a different merge sha, a branch move:** shown. The unpromoted Preview build was refused in every form. The promotion made a new sha, whose candidate preview was required: the old preview was refused once the branch moved. A release approved before a promotion ended `release_candidate_stale` and published nothing.
3. **Same-branch defaults, live content after a refusal, intentional rollback:** the first two were shown. **The rollback and `release_would_discard_live` (RB-05) weren't shown.**

## Notes and findings

- **No Podster bug was found.** Every refusal code and outcome matched the spec.
- **Approval of a stale release answers 200 with the release `failed` `release_candidate_stale`, not 409.** The spec's 3.3 table and 4.2 ("the same new refusals") read as if the approval is refused. Staging ends the release instead, and nothing is published either way. That's a wording question for the spec or the contract, not a safety gap. Ship's UI should treat both forms the same.
- **A stale release that waits for an upload slot spends that slot when it ends.** `rel_606197af…` ended stale only when the driver leased its upload step, 53 minutes after the move, and that took one of the room's two uploads for the hour. The job's rows-only recheck runs at each pass, and a release waiting on `release_upload_attempts` gets no pass before its slot. That matches the design, but a cheaper order is possible: recheck before taking the slot. It's a follow-up for the architect, not a failure.
- **The initial candidate,** in a room with a repository but no merge yet, read state `unverified` with sha null. That's acceptable.
- **The script's mistake:** it fetched `/<name>.html` and expected 200. Static assets answer `.html` paths with a 307 to the extensionless path. A rerun should follow the redirect or request `/<name>`.

## Not covered

- RB-05 (`release_would_discard_live` after going back to the Preview branch, then a rollback recorded with `rollback_to`) needs one more approved throwaway repository. It would run in about 25 minutes, since it takes two uploads (a promoted release, then a kept-script rollback).
- RB-06 needs the owner to narrow the release App's installation.
- The web UI (Ship's cards) wasn't exercised. This run was API-only.
- The pages weren't read from the live host after the promoted release. Its contents were confirmed from GitHub's tree and compare instead.
