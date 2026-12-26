# Answered-version fixes: staging check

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
