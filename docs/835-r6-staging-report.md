# Issue 835, R6: release-branch acceptance tests on staging

Step R6 of [issue 835](https://github.com/thachp/podster/issues/835) (docs/spec/RELEASE-BRANCHES.md, section 8): the issue's acceptance tests, RB-01 to RB-06, run against staging with real GitHub.

- **Date:** 2026-12-04, 21:46 to 22:53 UTC. RB-05 was run again from 23:07 to 23:13 UTC, in a second room with a second throwaway repository ([RB-05 rerun](#rb-05-rerun)).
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
| RB-02 The new head releases with its own approval | **PASS** (the page check was redone in the [rerun](#rb-05-rerun)) | `rel_86b35412a3ed4caca4062fa373202cd1`, a candidate-form request for `604918c5` (no preview), was `awaiting_approval`, then approved. It was served when the next slot came, and the live marker named it at `604918c5`. The script then fetched `/spanish-1.html` from the live host and got **307**. That's almost certainly the content Worker's extensionless-HTML redirect (to `/spanish-1`), so the bug is in the script, not in Podster (see notes). A read-only GitHub compare afterwards confirmed that `604918c5` is `ahead` of every merge: base, Spanish-1, Khmer-1, Khmer-2, Spanish-2, Preview-1 and Preview-2. Its `site/` tree holds `spanish-1.html`, `spanish-2.html`, `khmer-1.html` and `khmer-2.html`. So the live release holds both Spanish and Khmer. The rerun's corrected check, which requests `/<name>` and follows one redirect on the same host, read the Spanish and Khmer pages of a promoted release from the live host (RB-05-live). |
| RB-04 Live content stays after a refused release | **PASS** | After every refusal above (RB-01 both orders, RB-02's refusals and the stale approved release), the live marker named the base release `rel_747290fc…` at `de4d8827`. |
| RB-05 Would-discard-live refusal, and rollback | **PASS** (rerun) | Not shown in the first run: the check before it failed, and clean-up deleted the room. It passed in the [rerun](#rb-05-rerun), after the owner approved a second repository. |
| RB-06 Release App can't read: `release_branch_unverified` | **NOT SHOWN** | The owner would have to narrow the release App's installation for the run (spec). That wasn't asked for, and it changes App settings. |

## Against the issue's three bullets

1. **Spanish and Khmer, either order:** shown. The newest candidate held both, and the older one was refused at request and at approval. The promoted release that went live descends from all four merges.
2. **Preview build not on the Release branch, a different merge sha, a branch move:** shown. The unpromoted Preview build was refused in every form. The promotion made a new sha, whose candidate preview was required: the old preview was refused once the branch moved. A release approved before a promotion ended `release_candidate_stale` and published nothing.
3. **Same-branch defaults, live content after a refusal, intentional rollback:** shown. Same-branch defaults and live content after a refusal were shown in the first run. `release_would_discard_live` and the rollback were shown in the rerun.

## Notes and findings

- **No Podster bug was found.** Every refusal code and outcome matched the spec.
- **Approval of a stale release answers 200 with the release `failed` `release_candidate_stale`, not 409.** The spec's 3.3 table and 4.2 ("the same new refusals") read as if the approval is refused. Staging ends the release instead, and nothing is published either way. That's a wording question for the spec or the contract, not a safety gap. Ship's UI should treat both forms the same.
- **A stale release that waits for an upload slot spends that slot when it ends.** `rel_606197af…` ended stale only when the driver leased its upload step, 53 minutes after the move, and that took one of the room's two uploads for the hour. The job's rows-only recheck runs at each pass, and a release waiting on `release_upload_attempts` gets no pass before its slot. That matches the design, but a cheaper order is possible: recheck before taking the slot. It's a follow-up for the architect, not a failure.
- **The initial candidate,** in a room with a repository but no merge yet, read state `unverified` with sha null. That's acceptable.
- **The script's mistake:** it fetched `/<name>.html` and expected 200. Static assets answer `.html` paths with a 307 to the extensionless path. The rerun requested `/<name>` and followed one redirect on the same host.

## Not covered

- RB-06 needs the owner to narrow the release App's installation.
- The web UI (Ship's cards) wasn't exercised. This run was API-only.
- In the first run, the pages of the promoted release `rel_86b35412…` weren't read from the live host. GitHub's tree and compare confirmed them, and the rerun read a promoted release's pages from the host.

## RB-05 rerun

The owner approved the rerun on 2026-12-04 ("Yes, rerun RB-05"). It ran from 23:07 to 23:13 UTC with the same rules: test people only, the staging deployment unchanged, and one throwaway repository.

- **Room:** `ws_6f22bae856ce44e0a69ef87d50115b7e` in the test organization `org_f454ab05daa44ee09c50046009656f03`.
- **Agent:** `agt_a86c05407b944064810d8ab243c19698`.
- **Repository:** `podsterdev/e2e-m6-r6b-835-202612042307-2e3c` (ID 1484101007). **It was deleted at the end; a read answered 404.**
- **Clean-up:** release was switched off, the owner deleted the room (200 `deleted`), the agent was disconnected and both sessions were signed out.

| Step | Result | IDs and what was seen |
| --- | --- | --- |
| RB-05-base | **PASS** | Task `tsk_7d9c802418ff4c989844845b647db3bf` merged as `e8304c47`. Release `rel_e5a126c0fc2540c5b783be375a0726a3` was served in 93 s, and the marker named it. |
| RB-05-live | **PASS** | A separate Release branch was set up and read back `ready`. Spanish `tsk_1346dbaf…` merged as `28461cae`, then Khmer `tsk_271e11c7…` as `4b951fa8`. Promotion `prm_ff2a7d9ac99d41a7b8f6836b94dfb01e` (PR 4) merged as `798619d5`. A candidate-form release, `rel_6fc5061dfd68418693b3f476b7edf8f2`, was served in 16 s, and the marker named it. **The corrected page check read the base, Spanish and Khmer pages from the live host,** each 200 with its own content. |
| RB-05 | **PASS** | Release was set back to the Preview branch (configuration version 3). Task `tsk_9457f41263e647e6a20568a994698bb5` then merged as `be53afbe`. The candidate was `be53afbe`, state `would_discard_live`. GitHub's compare of the live commit `798619d5` with `be53afbe` read `diverged`, because the promotion's merge commit exists only on the Release branch. Both forms of request, task and candidate, got 409 `release_would_discard_live`, and the marker still named `rel_6fc5061d…`. A rollback to the base release, `rel_160585a7e04f4a27ac5c28047f124e30`, was asked by the admin, approved by the owner and served in 47 s. It went through the kept script, with no upload: the marker named the base release, `rel_e5a126c0…`, as the kept script's own release, and the live page was base's (`/khmer` answered 404). History lists `rel_160585a7…` with `rollback_to` = `rel_e5a126c0…`, and the promoted release as `replaced`. The candidate then read `ready`, with `rel_160585a7…` as the live release. |

The rollback stays distinguishable: it's its own release record, with `rollback_to` set. It skipped the would-discard block that had refused the normal releases, while those normal requests were refused.

## Web UI check (2026-12-25)

The first run, above, was API-only, and issue 951's check never saw step 1's "Confirming merge" row. This check drove Ship in the web app, as test people, through the stages a person sees. The script is `e2e/ship-835-web-staging.mjs`. RB-06 is still left out, for the reason above.

- **Date:** 2026-12-25, 06:24 to 06:28 UTC, against `gateway-staging.podster.dev` and `app-staging.podster.dev`. Staging wasn't deployed or changed for it.
- **People and agents:** two test people from staging's test sign-up, an owner and a room admin with merge and deploy grants, and one coding agent made under the owner. The browser was headless Chromium, started with the allow-listed environment from `e2e/child-env.mjs`, and carried only one test person's session at a time.
- **Room:** a new public room in a new test organization, with person review and release on.
- **GitHub:** Podster's provisioning App made one throwaway public repository in `podsterdev` for the room. The agent pushed only `podster/e2e-*` branches to it. **The repository was left for the owner to delete.**
- **Result:** **84 passed, 0 failed, 0 not run.** Clean-up passed, and no secret, session or agent token reached the output.
- **An earlier attempt** stopped during setup with no check run. The script asked for the admin's deploy grant before the room was public, and staging refused it with 409 `release_needs_public_room`, as it should. The script now gives that grant last. That attempt's room was deleted, but its repository was left too.

| Stage | Result | What was seen |
| --- | --- | --- |
| "Confirming merge" row (issue 951) | **PASS, caught** | The owner's Ship page was reloaded straight after the admin asked for the base task's merge. It loaded 1.2 s after the request, while the merge was still `requested`. Step 1 listed the task under "Approved, merge not confirmed yet", with "Confirming merge" and the line saying Podster is still reading the merges back from GitHub. Once the merge was confirmed, a reload listed the task as merged, with its merge commit, and the row was gone. The same "after" check passed for the second merge. |
| Release-branch setting | **PASS** | In Ship › Settings › Branches, the owner saw the Preview branch as Ready and the Release branch as "Same branch". The form refused a name under `podster/` before anything was sent. The confirm dialog named the new branch, said Podster creates and protects it, and said what's live stays live. "Set up" was accepted, and the page said it was setting up. The configuration read `ready` 13 s later, and after a reload the panel showed the new branch as Ready, with "Only Podster's promotions write this branch" and the way back to the Preview branch. |
| Promotion | **PASS** | A second task merged into the Preview branch. The candidate stayed the Release branch's head. Step 2's promote block said customers get only what's on the Release branch and offered the promotion. Opening and cancelling its dialog asked for nothing. The owner's promotion was accepted, and the page said nothing goes live now. Podster merged it in 13 s, and the candidate became the promotion's merge commit, `ready`. After a reload the block said "Promoted", naming that commit as the release candidate. |
| Step 3 card, before preview | **PASS** | It read "From the Release branch at that commit · includes 2 tasks" and "Not previewed yet", and it offered both "Preview the release candidate" and "Release to customers". |
| Preview of the candidate | **PASS** | The owner's preview request was accepted from step 3. The preview served the candidate as a preview of no task, with a build, 10 s later. After a reload, step 3 said "The preview shows this build" and stopped offering the preview. |
| Request and approval | **PASS** | The admin asked from step 3. The dialog named the previewed build and the candidate's commit on the Release branch. The page said the release waits for approval, and the room listed it as `awaiting_approval`. The owner approved it from the approval card in step 3. That dialog named the build in full and had an "Asked for by" row. The release was served 10 s later, and the app's live marker named it at the candidate's commit. |
| Live | **PASS** | The live banner said "Release 1 is live". Step 3 said nothing is new on the Release branch since r1 and pointed to promoting first. Step 1 had nothing approved waiting: the release carried both tasks. |
| Screens at 375 px and in dark mode | **PASS** | Ship › Settings, Ship › Releases at four stages (a promotion to make, a promoted candidate, a release waiting for approval, and live) and the promote dialog were checked at 375×812 light, 375×812 dark and 1440×900 dark: 52 checks. None scrolled sideways, and every text line was inside the screen. The lowest text contrast was 4.88:1 in light mode (a small section heading) and 5.28:1 in dark mode (faint secondary text). Each page really was light or dark. |

### Notes

- **No Podster bug was found.** Every screen said what the spec and the demo say, and every answer matched the R6 run's API results.
- Uploads didn't slow this run. The room's only two uploads, the candidate's preview and the release, were both in the same hour.
- The 1440×900 light view was used to do the actions, but it wasn't measured. The brief asked for 375 px and dark mode.

### Not covered

- RB-06, as before.
- A merge ending `outcome_unknown`, the `merge_not_confirmed` panel in a browser, and the "Release the newest instead" and "Roll back…" buttons.
- Screen readers, and keyboard-only use.

## Web check of going back, "Release the newest instead" and the merge_not_confirmed panel (2026-12-28)

The 2026-12-25 check, and issue 951's check (docs/951-staging-check.md), left three controls undriven in a browser. This check drove them, as test people, in headless Chromium started with the allow-listed environment from `e2e/child-env.mjs`. The script is `e2e/ship-rollback-web-staging.mjs`.

- **Date:** 2026-12-28, 16:44 to 16:49 UTC, against `gateway-staging.podster.dev` and `app-staging.podster.dev`, with staging at `26a85a97` and release on, as the brief said. This run didn't read the deployed version itself. Staging wasn't deployed or changed for it.
- **People and agents:** two test people from staging's test sign-up (2 sign-ups, no 429): an owner, and a room admin with merge and deploy grants. One coding agent, `agt_70238b69…`, made under the owner. Each browser context carried one person's session only.
- **Room:** `ws_f60755afcba448d5971355cb37d59a03` in the new test organization `org_3224f1536cf2494595c913aec688bd45`. It was made public, with person review on, release on and a separate Release branch, so no release needed a preview.
- **Uploads:** exactly two, releases 1 and 2. Going back used the kept script and took none. The run fit inside one hour, so the cap of 2 uploads per room per hour didn't slow it.
- **GitHub:** one throwaway public repository from Podster's provisioning App, `podsterdev/e2e-m6-rbw-202612281645-624d` (ID 1515417049). The agent pushed only `podster/e2e-*` branches to it. **It was left for the owner to delete.**
- **Clean-up:** grants taken back, release switched off, the room deleted (200, then a read answered 404), the agent disconnected, both people signed out. No secret, session or agent token reached the output.
- **Result:** **32 passed, 1 failed, 0 not run, 0 not caught.** The failure was the script's own wrong expectation, not a Podster bug (see the notes). The script now checks what the product shows. That changed check hasn't been run. Run 2, below, ran the updated script after PR 1392 changed the wording.

| Stage | Result | What was seen |
| --- | --- | --- |
| `merge_not_confirmed` panel | **PASS, caught on the first try** | The admin's Ship page was open on step 3's card for the Release branch's head, the base merge. The dialog was opened. Then the admin asked for task `tsk_1515154d…`'s merge, and "Ask to release" was clicked at once. Ship never offers a task whose merge it hasn't confirmed, so an unmodified page can't send this request. The browser's own POST was rewritten in flight to name that task and its head. The server answered **409 `merge_not_confirmed`** 0.4 s after the merge request, and a read straight after showed the merge still `requested`. The panel said "Not published" and "Podster hasn't confirmed this merge yet", that nothing was published and customers keep what they have, and to try again in a few minutes. Its only buttons were **Try again** and **Dismiss**. The room had 0 releases before and 0 after. Try again closed the panel and read Ship again, which still offered the base merge. Still nothing was written. |
| "Release the newest instead" | **PASS** | With the admin's page open on the card for the base merge, the owner promoted the new merge through the API (merged in 13 s, as `59a1ccd2`). The admin then asked from the stale card, unmodified, and the dialog still named the base merge. The server answered **409 `release_candidate_stale`, reason `newer_build`**. The panel read "This isn't the newest build on `release-…` any more", "A task has merged since you chose it. Nothing was published…", with **Release the newest instead** and Dismiss. Nothing was written. The button closed the panel and read Ship again. The card then named the promotion's commit `59a1ccd`, "includes 2 tasks", and still offered the release. Nothing was asked by that. An ask from the refreshed card was accepted, and the page said it waits for approval. Release 1, `rel_c845e9c0…`, was `awaiting_approval`. The owner approved it through the API, and it was served. The marker named it. |
| Second release | **PASS** | Task `tsk_16fa5c5e…` added `/khmer`. It merged, was promoted (as `9f70156e`), and was asked for and approved through the API. Release 2, `rel_585e90d8…`, was served. The marker named it, `/khmer` answered 200, and release 1 read `replaced`. |
| Going back, from History | **PASS** | On the admin's Ship, History listed r2 as Live and r1 as "Replaced by a later release · changes kept". "Go back to this" was offered on r1's row only, not on the live one. The dialog named r1's commit. It said this is a new release that needs approval by the owner or an admin, and that what was released since stays in the code. "Ask to go back" answered 200, and the page said it waits for approval. Read back: a new release `rel_68531fd1…` of r1's commit, `awaiting_approval` with `rollback_to` = r1, while the marker still named r2. |
| Approving the go-back | **PASS** (one check failed on the script's expectation) | The owner approved it from step 3's approval card in the web app, and the approval answered 200. The dialog named the commit, but it had no "Asked for by" row (see the notes). The go-back was served. Read back: within 9.4 s the marker named **release 1 at its own commit again**, which means the kept script and no upload. `/khmer` answered 404, `/` answered 200, and release 2 read `replaced`. |
| Ship after the go-back | **PASS** | The live banner said "Release 1 is live again" and "put back as release 3". History had three rows: r3 Live, "went back to r1", at r1's commit, and r2 "Replaced by a later release · changes kept". |

### Notes

- **No Podster bug was found.** Every refusal code, reason and outcome matched the spec and the R6 run's API results, and every panel said what `apps/web` and the demo say.
- **The failed check was the script's mistake.** It expected the go-back's approval dialog to have an "Asked for by" row. Only a dialog for a release made from a preview has that row. A go-back gets the plain-release dialog, and who asked shows on the approval card instead. **A wording question for the architect:** that plain dialog says "Podster uploads exactly commit … from the workroom's repository". A go-back to the kept script uploads nothing, and the dialog doesn't say this is a go-back. Nothing wrong was published either way.
- **The `merge_not_confirmed` panel is defensive only.** On a deployment with previews on, Ship offers a task's release only once its merge is confirmed. So the check had to rewrite the browser's request. The panel and the server's answer were real, but the request wasn't one a person's unmodified page sends.

### Not covered

- RB-06, as before.
- The would-discard-live panel's "Roll back…" link. Showing it needs the RB-05 setup and a preview's upload.
- The live banner's "Something wrong? Go back…" control. The go-back was asked from History.
- A merge ending `outcome_unknown`. Screen readers, and keyboard-only use. Phone widths and dark mode weren't measured: this run used 1440×900 light only.

### Run 2 (2026-12-28, after PR 1392)

Run 1's wording question was settled by the architect's ruling and built in PR 1392. That PR was merged and deployed to staging at `46862b1f`, and the probes passed, as the coordinator said. This run didn't read the deployed version itself. In the updated script, the go-back's approval checks expect PR 1392's wording, and the "Asked for by" expectation is gone.

- **Date:** 2026-12-28, 17:59 to 18:04 UTC. Same rules and setup as run 1: 2 test sign-ups (no 429), 2 uploads, all within one hour.
- **Room:** `ws_172832fcf34d4b82ae516f6afcd4ecc9` in the new test organization `org_9eb4e458dc1f4514b3844e9891fc3fb0`, with agent `agt_bd51f48b…`.
- **GitHub:** `podsterdev/e2e-m6-rbw-202612281800-d7ea` (ID 1515507406). **It was left for the owner to delete,** as was run 1's.
- **Clean-up:** passed. Grants were taken back, release was switched off, the room was deleted (200, then a read answered 404), the agent was disconnected and both people were signed out. No credential appeared in the output.
- **Result:** **35 passed, 0 failed, 0 not run, 0 not caught.**

| Stage | Result | What was seen |
| --- | --- | --- |
| `merge_not_confirmed` panel | **PASS, caught on the first try** | The request was rewritten in flight, as in run 1. It got 409 `merge_not_confirmed` 0.4 s after the merge request, with the merge still `requested`. The panel's words and buttons (Try again, Dismiss) were as in run 1. Read back: 0 releases before, after the refusal and after Try again. |
| "Release the newest instead" | **PASS** | The stale card's unmodified request got 409 `release_candidate_stale`, `newer_build`, and wrote nothing. The button re-read Ship, and the card named the promotion `e1fbc1d` ("includes 2 tasks"). The release asked from it, `rel_58f0a880…`, was served, and the marker named it. |
| Second release | **PASS** | `rel_13a36734…` was served with `/khmer` (200), and release 1 read `replaced`. |
| Going back, from History | **PASS** | As in run 1. The new release was `rel_49281bc9…`, with `rollback_to` = release 1, while the marker still named release 2. |
| The go-back's approval (PR 1392) | **PASS** | The owner's approval card read "Going back to release 1". Its trigger was "Approve going back to commit …". The dialog was titled "Approve going back to release 1?". It said "This is a rollback to release 1, commit …", "Podster serves release 1's kept copy again as …", "Serving the kept copy uploads nothing new and builds nothing." and "Release 2 stops being served". It **did not** say "Podster uploads exactly commit". The approval answered 200. |
| After the go-back | **PASS** | It was served, and within 9.4 s the marker named release 1 at its commit again: the kept copy, with no upload. `/khmer` answered 404 and `/` answered 200. Release 2 read `replaced`. The banner said "Release 1 is live again" and "put back as release 3", and History listed r3 as Live, going back to r1. |

- **No Podster bug was found.** The wording matched the copy as served, which uses the kept copy (`services_switch` true). The `services_switch` false wording, "Podster uploads commit … again", wasn't shown: this run had no rollback that needed a new upload.
- Not covered: as in run 1.
## Web check of going back by an upload, and the live banner's "Go back…" (2026-12-28)

The other 2026-12-28 runs (PR 1391) only went back to the kept copy, and only from History. A room keeps one previous script (`release_config.kept_previous`). So going back to an older release than that is an upload, and the owner's approval is worded for an upload (`services_switch` false, PR 1392's wording). This check drove both ways in headless Chromium, as test people. The browser was started with the allow-listed environment from `e2e/child-env.mjs`. The script is `e2e/ship-rollback-reupload-staging.mjs`.

- **Date:** 2026-12-28, 18:17 to 19:20 UTC, 63 minutes, against `gateway-staging.podster.dev` and `app-staging.podster.dev`. Staging was at `46862b1f`, as the coordinator said; this run didn't read the deployed version itself. Staging wasn't deployed or changed for it.
- **Uploads:** four, in a room whose cap is 2 per hour. Releases 1 and 2 went out at once. Release 3 waited 3505 s, about 58 minutes, in `uploading` for a slot. The go-back to release 1 was the fourth upload, served 20 s after approval. The go-back to release 2 used the kept copy and took none.
- **People and agents:** two test people (2 sign-ups, no 429), an owner and a room admin with merge and deploy grants, and agent `agt_35b794a7…`.
- **Room:** `ws_2747a37cdb29481799bef1213254f81b` in the new test organization `org_0a9974e7ca274f538f444e3bca9e1abf`. It was public, with person review on, release on and a separate Release branch.
- **GitHub:** `podsterdev/e2e-m6-rru-202612281817-483b` (ID 1515527305). **It was left for the owner to delete.** An earlier attempt at 18:15 stopped on the script's own mistake: it read the app's host before any release had made one. That attempt used 2 sign-ups and 1 upload in its own room, and it was cleaned up. Its repository, `podsterdev/e2e-m6-rru-202612281815-baa1`, was left too.
- **Clean-up:** passed. Grants were taken back, release was switched off, the room was deleted (200, then a read answered 404), the agent was disconnected and both people were signed out. No credential appeared in the output.
- **Result:** **29 passed, 0 failed, 0 not run.**

| Stage | Result | What was seen |
| --- | --- | --- |
| Releases 1 to 3 | **PASS** | Each was a merge adding a page (`/one`, `/two`, `/three`), promoted, asked for by the admin and approved by the owner, all through the API. `rel_862af7c5…`, `rel_0fa03c8d…` and `rel_85b4a81e…` were served. Each time the marker named the new release, its page answered 200, and the release before read `replaced`. |
| The live banner's "Something wrong? Go back…" | **PASS** | On the admin's Ship, the banner said "Release 3 is live" and offered the go-back. Its dialog was titled "Go back to release 2?" and named release 2's commit. It said the go-back needs approval by the owner or an admin, and that what release 3 added stays in the code. "Ask to go back" answered 200, and the page said it waits for approval. Read back: `rel_91710cd4…`, `awaiting_approval`, with `rollback_to` = release 2, while the marker still named release 3. |
| Approving going back to the kept copy | **PASS** | The owner's card read "Going back to release 2". The dialog was titled "Approve going back to release 2?". It said "This is a rollback to release 2, commit …", "Podster serves release 2's kept copy again as …", "Serving the kept copy uploads nothing new and builds nothing." and that release 3 stops being served. It said neither "Podster uploads exactly commit" nor "Podster uploads commit … again from". The approval answered 200. It was served 4 s later, and the marker named **release 2's own release**: the kept copy, no upload. `/three` answered 404, `/two` 200, and release 3 read `replaced`. |
| Ship after it | **PASS** | The banner said "Release 2 is live again" and "put back as release 4", and offered no banner go-back. |
| Going back to release 1 from History | **PASS** | Release 1 isn't the kept copy. History offered "Go back to this" on its row, and the dialog named its commit. The ask answered 200, and the page said it waits for approval. Read back: `rel_d81c706f…`, `awaiting_approval`, with `rollback_to` = release 1. |
| Approving going back by an upload | **PASS** | The owner's card read "Going back to release 1". The dialog was titled "Approve going back to release 1?". It said "This is a rollback to release 1, commit …", "Podster uploads commit … again from …'s repository" and that the live release stops being served. It **never mentioned the kept copy** and didn't say "uploads exactly". The approval answered 200. The go-back was uploaded and served. The marker named **the go-back itself** at release 1's commit, which means a new script, not release 1's. `/two` answered 404, `/one` 200, and the go-back to release 2 read `replaced`. |
| Ship at the end | **PASS** | The banner said "Release 1 is live again" and "put back as release 5". History had five rows, with r5 Live, going back to r1, at release 1's commit. |

- **No Podster bug was found.** Both wordings matched how the job then served the go-back: the kept copy's own release with no upload, then an upload as its own release.
- **Not covered:** a go-back approved as the kept copy whose copy can't be used at the switch, which the dialog says becomes an upload; that needs a kept script made unusable. Also RB-06, phone widths, dark mode, screen readers and keyboard-only use.

## Web check of the would-discard panel and its "Roll back…" link (2026-12-28)

The RB-05 rerun showed `release_would_discard_live` through the API only, and no run had shown its "Not published" panel in a browser. This check used the RB-05 recipe to show that panel and its "Roll back…" link (`apps/web` ship/release-step.tsx) in headless Chromium, as test people. The browser was started with the allow-listed environment from `e2e/child-env.mjs`. The script is `e2e/ship-would-discard-web-staging.mjs`.

- **Date:** 2026-12-28, 19:25 to 20:27 UTC, 62 minutes, against `gateway-staging.podster.dev` and `app-staging.podster.dev`. Staging was as last deployed; the coordinator named `46862b1f`, and this run didn't read the deployed version. Staging wasn't deployed or changed for it.
- **Uploads:** three, in a room capped at 2 per hour. Releases 1 and 2 went out at once. The preview was the third, served 3498 s after it was asked for: it waited for a slot. The go-back used the kept copy and took none.
- **People and agents:** two test people (2 sign-ups, no 429), an owner and a room admin with merge and deploy grants, and agent `agt_d12fb0fa…`.
- **Room:** `ws_d9fec4111a394287a624a791d145be45` in the new test organization `org_127369be787c44e3b4b238cbc6c091e1`. It was public with person review on.
- **GitHub:** `podsterdev/e2e-m6-wdw-202612281925-21f9` (ID 1515601361). **It was left for the owner to delete.**
- **Clean-up:** passed. Grants were taken back, release was switched off, the room was deleted (200, then a read answered 404), the agent was disconnected and both people were signed out. No credential appeared in the output.
- **Result:** **24 passed, 0 failed, 0 not run.**

| Stage | Result | What was seen |
| --- | --- | --- |
| Release 1 | **PASS** | The base merge was released from the Preview branch: a task-form request by the admin, approved by the owner, through the API. `rel_a8c818cd…` was served, and the marker named it. |
| Release 2 | **PASS** | A separate Release branch was set up (ready in 16 s). A merge adding `/spanish` was promoted (merged in 13 s, as `726b59e2`), then asked for and approved through the API. `rel_db316c4f…` was served. The marker named it, `/spanish` answered 200, and release 1 read `replaced`. |
| Would-discard setup | **PASS** | Release was set back to the Preview branch (configuration version 3), and a merge adding `/khmer` landed there. The candidate was that merge, reading **`would_discard_live`**. A task preview of it was made through the API, so that step 3 offers its release, and it was served with a build. |
| The panel | **PASS** | Step 3 offered "Release to customers" for the preview's build. The admin asked, unmodified, and the browser's request got **409 `release_would_discard_live`**. The panel said "Not published" and "This build doesn't include what customers have now". It also said "It leaves out r2 (`726b59e`). Publishing it would take those changes away. To go back on purpose, use Roll back." Its way on was the **"Roll back…" link, `href="#ship-history"`**, beside Dismiss, with no "Release the newest instead". Read back: 2 releases before and after, and the marker still named release 2. |
| "Roll back…" | **PASS** | Clicking it set the address to `#ship-history`, with History's heading on screen. From there History offered going back to release 1 by its commit. "Ask to go back" answered 200, and the page said it waits for approval. Read back: `rel_61a7e586…`, `awaiting_approval`, with `rollback_to` = release 1. |
| Approval and serving | **PASS** | The owner's card read "Going back to release 1". The dialog was titled "Approve going back to release 1?". It said "This is a rollback to release 1, commit …" and "Serving the kept copy uploads nothing new and builds nothing.", and it didn't say "uploads exactly". The approval was given in the web app (200), and the go-back was served 4 s later. Read back: the marker named release 1 again, which means the kept copy and no upload. `/spanish` answered 404, `/` 200, and release 2 read `replaced`. |
| Ship after it | **PASS** | The banner said "Release 1 is live again" and "put back as release 3". The candidate read `ready`: the `/khmer` merge descends from what's live again, as in the RB-05 rerun. |

- **No Podster bug was found.** The panel's words were candidate-model.ts's `release_would_discard_live` wording with the live release's name and commit, and the link went where release-step.tsx sends it.
- **Not covered:** the panel's Dismiss; the candidate-form (separate branch) request, which can't be would-discard because the Release branch only moves by promotions; RB-06; phone widths; dark mode; screen readers; and keyboard-only use.
