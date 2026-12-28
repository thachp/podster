# Answered-version fixes: staging check

There are three runs, newest last. [Run 3](#run-3-2026-12-28-after-pr-1387) is the clean rerun on PR 1387's fix: 26 passed, 0 failed. [Run 2](#run-2-2026-12-26-after-pr-1387) was spoiled by the machine's load and the network. Run 1 found the bug that PR 1387 fixes. Runs 1 and 2 are kept as history.

## Run 1, 2026-12-26 05:11 UTC

This is the first staging check of PRs 1376, 1379, 1382 and 1383 (issue 1380). Before them, after a change of yours, the page's read stayed behind until `router.refresh` landed. A second change sent from the page before then carried the old version and was refused as stale, although nobody else had changed anything. The check asks two questions:

1. **Two in a row:** does a second change of your own now succeed?
2. **Someone else:** is a change made by someone else still refused, with exactly one conflict message, and nothing overwritten?

- **Date:** 2026-12-26, 05:11 to 05:13 UTC.
- **Staging:** `gateway-staging.podster.dev` and `app-staging.podster.dev`, which the brief says are deployed at `957f71ac` with all four PRs. This run didn't read the deployed version itself.
- **Driven by:** [`e2e/answered-version-staging.mjs`](../e2e/answered-version-staging.mjs), built on `e2e/lib.mjs`'s `Person`, `releaseRun` from `e2e/m6-release-run.mjs` (for the repository) and `RoomPublisher`. It drives Playwright's Chromium, started with `e2e/child-env.mjs`'s environment.
- **People:** two takes of staging's test sign-up, with no 429. The owner O used the web. A, a person in O's organization, joined as a member and was made an admin during the Team check. A's changes went through the API, playing a second person working at the same time.

| | ID |
| --- | --- |
| Organization | `org_8891637a751a43d695f669ef466632b0` |
| Room (deleted at the end) | `ws_1342865d15f54fb2806698f10ccf1e2b` |
| Idea | `idea_a5445ae0e9464410ab8d304bca51e630` |
| Decisions | `dec_3c607ed1804f4ece859739fb137ce64e`, `dec_2c5de19b7a694c83aa7d9be9799b4e7e` |
| Repository (left on GitHub) | `podsterdev/e2e-m6-qaav-202612260511-dc72` |

## How each case was driven

- **Two in a row:** O made two or three changes in one page load, with no reload between them. The bug only shows when the second change goes out before the first one's refresh lands. To force that case, the script held the page's React Server Component requests (the `RSC: 1` fetches that `router.refresh` sends) for 8 s while the changes ran. Each row says how many refreshes were still held when each later command was sent. Every count was at least 1, so every later change really did go out before the page had caught up.
- **Someone else:** O's page loaded first. Then A changed the record through the API, and O made a change from the page.
- **Pass criteria:** the script read each command's status and error code from the network, counted the visible conflict messages on the page, and read the record back from the API.

## Results

The run gave 21 passes and 2 failures, with all 2 sign-ups used. One failure is a real product bug (Finding 1). The other came from a wrong expectation in the script, which is now fixed (Finding 2).

### Two in a row

| Screen | Changes, in one page load | Answers | Refreshes held at the later sends | Conflict messages | Read back | Result |
| --- | --- | --- | --- | --- | --- | --- |
| Team | Coordinator access for A, then Make admin | 200, 200 | 1 | 0 | A is admin | Pass |
| Overview | a tag, another tag, then the goal | 200, 200, 200 | 1, 2 | 0 | goal saved; **tags `by-admin, beta`: `alpha` lost** | **Fail** (Finding 1) |
| Settings, Features | Cycles on, then Design on | 200, 200 | 1 | 0 | both on | Pass |
| Settings, Code and releases | Switch release on, then off | 200, 200 | 1 | 0 | off, version 0 to 2 | Pass |
| Design, Who can open it | Anyone with the link, then Room only | 200, 200 | 1 | 0 | Room only, version 0 to 2 | Pass |
| Ideas (sheet) | Archive, then Restore | 200, 200 | 1 | 0 | not archived, version 2 to 4 | Pass |
| Decisions | Accept, Deprecate, then Archive | 200, 200, 200 | 1, 2 | 0 | deprecated and archived | Pass |
| Cycles (Board strip) | Edit the goal, then End cycle | 200, 200 | 1 | 0 | goal saved, ended | Pass |

### Someone else

| Screen | A's change through the API | O's change from the page | O's answer | Conflict messages | Read back | Result |
| --- | --- | --- | --- | --- | --- | --- |
| Team | set the tags | Remove admin (authority) | 409 `version_conflict` | 1 | A still admin; A's tags | Pass |
| Overview | set the goal | add a tag | 409 `version_conflict` | 1 | A's goal; tags unchanged | Pass |
| Settings, Features | Testing on | the Deliverables switch | 409 `version_conflict` | 1 | Testing on; Deliverables still on, as staging starts new rooms | Pass in substance (Finding 2) |
| Settings, Who can see it | set the goal | Make public (visibility, authority, naming the preview's hash) | 409 `version_conflict` | 1 | still private; A's goal | Pass |
| Ship, Branches | release off | a separate release branch | 409 `version_conflict` | 1 | release off, no branch, A's version | Pass |
| Design, Who can open it | the Demo public | Anyone with the link | 409 `version_conflict` | 1 | public, at A's version | Pass |
| Ideas (sheet) | erase their idea's text | Archive | 409 `version_conflict` | 1 ("Someone decided first") | not archived; erased | Pass |
| Decisions | accept | Reject | 409 `version_conflict` | 1 | accepted | Pass |
| Cycles (Board strip) | edit the goal | edit the goal | 409 `version_conflict` | 1 | A's goal | Pass |

Clean-up passed. The Demo went back to Room only and release was off. The room was private, then deleted (200, and a read gave 404 afterwards). Both people were signed out. No sign-up secret or session appeared in the output.

## Findings

### 1. Product bug: a second tag silently replaces the first (Overview, tags)

O added `alpha` and then `beta` in one page load, and both saves answered 200. Reading the room back gave the tags `by-admin, beta`, so `alpha`, O's own first change, was lost without any message.

The cause is in `apps/web/app/(shell)/w/[id]/overview/tags-editor.tsx`. `add` builds the whole set from the page's `tags` prop (`withTag(tags, draft)`), and `PUT tags` replaces the whole set. Until the refresh lands, that prop still holds the list from before the first save. Since PR 1379, the second save carries the right policy version, so the server accepts the stale list. Before PR 1379, the stale version made the server refuse it, which was a false conflict but lost nothing. So the fix turned a false conflict into a silent overwrite of our own change. Removing a tag builds its list the same way (`tags.filter(...)`).

- **Reproduced** with refreshes held for 8 s. With nothing held, the same thing happens whenever the second tag is sent before the refresh lands.
- **Not fixed here,** as the brief says.
- **Not checked:** whether other forms that send a whole list built from the page's read have the same problem, for example blocked organizations or applications in Settings.

### 2. Script expectation, not a product bug: Deliverables starts on in staging's new rooms

The someone-else check on the Deliverables switch expected Deliverables to read off afterwards. It read on. Staging sets `NEW_ROOMS_REQUIRE_DELIVERABLES` to `"true"` (`apps/api/wrangler.jsonc`; `docs/staging.md`), so the room started with Deliverables on, and O's click asked to turn it off. O got 409 `version_conflict` with one conflict message, and the value stayed on. That means the server refused the change and nothing was overwritten. The script now reads the value before and checks that it's unchanged. **That corrected check hasn't been run:** a rerun needs two more sign-ups and a new repository, and the run had already stopped on Finding 1.

## What this didn't cover

- **Setting a separate release branch.** On Ship it was tried only in the someone-else case, where it was refused, so no branch setup or GitHub ruleset change ever started. Two branch changes in a row can't happen in one page load. A successful branch change leaves the configuration `setting_up`, which hides the next control, and the server refuses changes while a setup runs (`branch_setup_in_flight`). Release on and off covered the release configuration's two in a row instead.
- **The Decisions editor and the Ideas Accept and Reject forms.** Decisions used Accept, Deprecate and Archive, and Ideas used Archive and Restore.
- **Timing without held refreshes.** No check ran with refreshes left alone, so natural timing wasn't measured.
- **Other browsers and sizes.** Only Chromium at 1440×900 was used.
- **Logs.** No logs were read.

## Run 2, 2026-12-26, after PR 1387

This was the rerun after PR 1387 ("whole-value forms build from our own latest state"). The coordinator says PR 1387 is deployed to staging at `26a85a97` and that the signed-out probes passed; this run didn't read the deployed version itself. The branch was merged with `origin/main` at `26a85a97` first. Two checks were added:

- In Overview, a tag added and then removed at once.
- In Settings, the Testing switch flipped twice in a row, which must end where it started.

- **Time:** 22:28 UTC on 2026-12-26 to 00:00 UTC on 2026-12-27. The machine's load average was above 100 throughout, and this was the only script run.
- **People:** 2 sign-ups, with no 429.
- **IDs:** room `ws_0406ad36ae4e48afb552ec39b89ad64c`, deleted at the end; organization `org_68fb414a52f44d5893f7ba9ae2ec98fd`; repository `podsterdev/e2e-m6-qaav-202612262228-18d8`, left on GitHub.

**Result: 11 passed, 13 failed. The run isn't a valid check of the someone-else cases, and it found no product bug.**

### What it did show

| Check | Answers | Refreshes held at the later sends | Conflict messages | Read back | Result |
| --- | --- | --- | --- | --- | --- |
| Overview: add a tag, then remove it at once (new) | 200, 200 | 1 | 0 | the list as before: no `delta`, nothing lost | Pass |
| Settings: the Testing switch flipped twice (new) | 200, 200 | 1 | 0 | off to off: the second flip wasn't built from the stale read | Pass |
| Settings: Cycles, then Design | 200, 200 | 1 | 0 | both on | Pass |
| Release: on, then off | 200, 200 | 1 | 0 | off, version 0 to 2 | Pass |
| Decisions: Accept, Deprecate, Archive | 200, 200, 200 | 1, 2 | 0 | deprecated and archived | Pass |
| Cycles: edit the goal, then end | 200, 200 | 1 | 0 | goal saved, ended | Pass |

Clean-up passed: release was off, the room was made private and deleted (a read gave 404 afterwards), and both people were signed out. No secret or session appeared in the output.

### Why the rest failed (harness and machine, not the product)

- **Pages didn't load.** Nine page loads timed out at 60 s or failed with `net::ERR_NETWORK_CHANGED`. That hit Team (both checks), Overview's three in a row, visibility, Design (both checks), Ideas (both checks) and the Cycles someone-else check. With the load average above 100, the run took 92 minutes, against 2 minutes for run 1.
- **A was never made an admin.** The Team page never loaded, and the script's fallback that makes A an admin through the API ran only after that page. So A stayed a member, and A's changes were refused 403 `not_allowed` in the Overview, Settings, Ship and Decisions someone-else checks. O's change then went through, which is correct when nobody else changed anything. Those four failures test nothing about conflicts.
- **The Ship check started a release branch setup.** Because A's switch-off was refused, O's separate release branch `release-qa` was accepted, and a setup started on the repository. Clean-up switched release off and deleted the room. This run didn't read whether that setup moved the repository's rulesets, or whether a `release-qa` branch exists on GitHub. The repository is a throwaway and stays listed for the owner to remove.
- **Script fixes since:**
  - The admin fallback now runs on its own, whatever the Team page did, and stops the run if it fails.
  - A someone-else check no longer makes O's change when A's change was refused, so it can't really change the record or start a setup.
  - Neither fix has been run.

### Still not verified after run 2

- Overview's three in a row, the original bug's case, on the deployed fix. The new add-then-remove tag check did pass on it.
- Runner rules edited twice in a row. No check was added; the switch-flip check was added instead.
- Every someone-else case on this deployment. They passed in run 1, at `957f71ac`.
- The Deliverables expectation fix. Its check couldn't test anything here, because A's change was refused.

## Run 3, 2026-12-28, after PR 1387

This run was on staging at `26a85a97`, which includes PR 1387, according to the coordinator; this run didn't read the deployed version itself. `origin/main` hadn't moved, so the branch already contained it.

- **Time:** 16:32 to 16:35 UTC. The 1-minute load average was 9 when it started, and this was the only script run.
- **People:** 2 sign-ups, with no 429.
- **IDs:** room `ws_5cec903fe28940f3962980bf2f2bc389`, deleted at the end; organization `org_dafe0bbb3cdd4e5997009f4306308d4f`; repository `podsterdev/e2e-m6-qaav-202612281633-2c68`, left on GitHub.

Since run 2, the script has four changes:

- Overview's pair is now **three tags, then the goal**.
- A new check makes **two Runner rules edits** in a row in Settings › Rules: Require approval before each run, then Owner checks each run before it's sent, each saved on its own.
- The **admin fallback** runs whatever the Team page did, and stops the run if it fails.
- A someone-else check **skips O's change** when A's change was refused.

**Result: 26 passed, 0 failed. No product bug was found.**

### Two in a row

Every answer was 200 and there were no conflict messages. At every later send, at least one refresh was still held.

| Screen | Changes | Refreshes held at the later sends | Read back |
| --- | --- | --- | --- |
| Team | Coordinator access, then Make admin | 1 | A is admin |
| Overview | `alpha`, `beta`, `gamma`, then the goal | 1, 2, 3 | tags `by-admin, alpha, beta, gamma`; goal saved |
| Overview | add `delta`, then remove it at once | 1 | the list as it was before |
| Settings | Cycles on, then Design on | 1 | both on |
| Settings | the Testing switch flipped twice | 1 | off to off |
| Settings › Rules | two Runner rules edits | 1 | both switches went false to true |
| Release | on, then off | 1 | off, version 0 to 2 |
| Design | Anyone with the link, then Room only | 1 | Room only, version 0 to 2 |
| Ideas | Archive, then Restore | 1 | not archived, version 2 to 4 |
| Decisions | Accept, Deprecate, Archive | 1, 2 | deprecated and archived |
| Cycles | edit the goal, then end | 1 | goal saved, ended |

### Someone else

In all nine cases A's change answered 200, O's change answered 409 `version_conflict`, and exactly one conflict message showed. In every case the read-back kept A's change:

- **Team:** Remove admin was refused (authority); A is still admin.
- **Overview:** a new tag was refused; A's goal stayed.
- **Settings:**
  - the Deliverables switch was refused; it stayed on, as staging starts new rooms.
  - Make public was refused (visibility, authority); the room stayed private.
- **Ship:** the release branch was refused; release stayed off with no branch, at A's version. No setup started.
- **Design:** O's change was refused; the Demo stayed public, at A's version.
- **Ideas:** Archive was refused ("Someone decided first").
- **Decisions:** Reject was refused; the decision stayed accepted.
- **Cycles:** O's edit was refused; A's goal stayed.

The Deliverables expectation fix passed here for the first time.

Clean-up passed: the Demo went back to Room only, release was off, the room was made private and deleted (a read gave 404 afterwards), and both people were signed out. No secret or session appeared in the output.

### Not covered by run 3

- **The two new safeguards never fired.** Every A change was accepted and the web made A an admin, so the admin fallback and the skip on a refused change both ran without being triggered.
- **A successful separate release branch,** as in run 1.
- **Timing without held refreshes, other browsers and sizes, and logs.**
- **Leftovers from earlier runs, not checked:**
  - Whether run 2's release branch setup left rulesets or a `release-qa` branch on `podsterdev/e2e-m6-qaav-202612262228-18d8`.
  - The repositories from runs 1 and 2, which are still on GitHub.
