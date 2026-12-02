# E10 plan: existing repositories on staging

**Proposed,** 2026-12-02, for the architect, as the run plan for slice E10 of [Use an existing GitHub repository](../spec/EXISTING-REPO.md#10-build-plan) (issue 741). Nothing here has run. It's the staging acceptance for a **public** repository, as the owner ruled on 2026-12-01 ("Yes, public first"). The private run follows spike E1b and isn't planned here.

E10 is also **spike E1d, run for real.** The owner answered question 2 on 2026-12-02 ("Provisioning + Contents read"), so the provisioning App, installed only on `podsterdev`, makes the fork. Nobody has yet forked with an App that has no installation on the source's account, nor with Administration write in place of Repository creation write ([E10 and spike E1d](../spec/EXISTING-REPO.md#e10-and-spike-e1d)). Step 1 answers both.

## Before the run

Each must be true, in this order. None of it is the run itself.

1. **Slices E1 to E9 are merged** to main.
2. **The owner has run [`scripts/wizards/existing-repo-upstream-app.sh`](../../scripts/wizards/existing-repo-upstream-app.sh)** to the end: the provisioning App holds and its installation has accepted exactly Administration write, Contents read and Metadata read; `podster-staging-upstream` exists as [section 9](../spec/EXISTING-REPO.md#9-whats-new-api-contracts-migrations-and-cloud) lists; the API holds `GITHUB_UPSTREAM_APP_ID` and `GITHUB_UPSTREAM_APP_KEY`; the gateway holds `UPSTREAM_APP_CLIENT_ID`, `UPSTREAM_APP_CLIENT_SECRET` and `UPSTREAM_APP_SLUG`. Checked by name with `npx wrangler secret list --env staging` from `apps/api` and `apps/gateway`.
3. **`FORK_APP` is `provisioning`** in `apps/api/wrangler.jsonc`'s staging variables, merged.
4. **The switch PR** sets `EXISTING_REPOSITORIES` to `true` in the staging variables of both `apps/api/wrangler.jsonc` and `apps/gateway/wrangler.jsonc`, and nowhere else, with tests saying so ([question 11](../spec/EXISTING-REPO.md#11-questions-for-the-owner), decided as recommended: after E1 to E9 and this plan's review). `REPOSITORY_REQUESTERS` stays `operators,test-people`. **The switch PR exists:** [PR SWITCHPR](https://github.com/thachp/podster/pull/SWITCHPR), with tests on both Workers that it's set for staging alone. It takes effect only once deployed (item 5).
5. **Deployed** with `scripts/deploy-staging --web` (API, gateway and web together, since the API and the gateway both read the switch), and its signed-out probes pass.
6. **A new throwaway public test repository, made for E10,** on a GitHub account other than `podsterdev` (the E1 wizard's test organization will do), named for the run, such as `podster-e10-public-<date>`, with a README and at least two commits, which the owner can push to and merge in. Not E1's repositories and not anyone's real one. It must not be a fork and must not be archived. **It is deleted after the run** ([below](#after-the-run)).
7. **A test agent** that can accept and submit in a room: a Runner paired to the room, or the e2e test agent. **Two people** who don't control each other's agents: the room's owner (an operator, or a test person), and a reviewer, so [decision 195](../spec/PRODUCT.md#decisions-needed)'s independent review can pass.

## The steps

"Read" means a read-only call: `gh api` under the owner's sign-in for GitHub, the web or the room's repository read for Podster. Nothing here writes to GitHub except what a step names, and every write on the test repository is the owner's, in the browser, as a user's would be. Record each step's time, the IDs, the statuses and the SHAs, never tokens or message bodies.

| # | Step | Who | What's checked | Passes when |
| --- | --- | --- | --- | --- |
| 1 | **Link.** Start a workroom → "Use my GitHub repository" → install `podster-staging-upstream` on the test account, **only on the test repository**, authorizing it when GitHub asks → back on the callback → pick the repository in the picker → create the room | Owner, in the browser | The callback lands on Start a workroom with the picker, not an error word. The room's repository read: `source` `upstream`, then the link `ready`. On GitHub: `gh api repos/podsterdev/<copy> --jq '{fork, parent: .parent.full_name, archived}'`; the copy's rulesets (`gh api repos/podsterdev/<copy>/rulesets`) as ADR 0009's, plus the `podster/pr/*` one; its Actions off | The link is `ready`; the copy is a fork whose parent is the test repository, unarchived, with the rulesets and Actions off. **This is E1d's answer.** A link ending `fork_not_allowed`, `token_refused` or `fork_app_not_configured` stops the run: record the reason and bring question 2 back to the owner |
| 2 | **Accept a task, so the sync runs.** First push one commit to the test repository's default branch (the user working). Then make a task in the room and have the agent accept it | Owner pushes; agent accepts | The copy's default branch head (`gh api repos/podsterdev/<copy>/branches/<default> --jq .commit.sha`) against the test repository's | The copy's head equals the upstream's head, including the new commit, within a minute of the accept; no `sync_diverged` |
| 3 | **Submit, review, then Send to GitHub.** The agent pushes its work on a task branch of the copy and submits. The reviewer approves. The room's owner presses Send to GitHub | Agent, reviewer, owner | On the copy: `podster/pr/<task_id>` at the reviewed commit, and nothing else new on the default branch. On the test repository: `gh api repos/<test repo>/pulls?state=open` shows one pull request from `podsterdev:podster/pr/<task_id>` into the default branch, opened by `podster-staging-upstream[bot]`, `maintainer_can_modify` `false`, its head the reviewed commit. Its title and body: no live `@` or `#` reference, links to the room only. The task shows the pull request as open | All of it, and the room recorded the pull request's number |
| 4 | **Merge on GitHub and observe it.** Merge the pull request in the test repository's page, as its owner | Owner, in the browser | The task's pull request state, read from the room, over the next hour (the hourly read; webhooks for this App aren't routed yet). Then accept a second task, so the sync runs again | Within an hour the task shows "merged on GitHub"; after the second accept, the copy's default branch head equals the upstream's, now including the merge |
| 5 | **Uninstall the App and watch the copy archive.** First send a second task's pull request and **leave it open**, so the hourly read of a sent pull request notices the change, not only the daily read. Then uninstall `podster-staging-upstream` from the test account (its Settings → Applications → Configure → Uninstall) | Owner, in the browser | The link, read from the room; the agent's repository access; the copy (`gh api repos/podsterdev/<copy> --jq .archived`); the open pull request on the test repository | Within an hour, at most a day: the link `suspended`, `upstream_access_lost`; the agent's `get_repo_access` refused and its live token revoked; the copy archived and not deleted; the open pull request still open on the test repository, untouched |

**Optional, if time allows:** reinstall the App on the same repository within 7 days. The link should go back to `ready` and the copy unarchived, at the next daily read at most. Otherwise the copy is deleted 7 days after its archive; that delete is not waited for in E10, and is checked later by a read.

## What else is checked throughout

- **Logs carry IDs only.** Tail the API and gateway for the run (`npx wrangler tail --env staging` from each app's folder), and look for any token, code, `state`, repository name, pull request title or message body. One found fails the run.
- **Nothing is written to the test repository** but the one pull request a send opens. Its commits, branches, settings and other pull requests are unchanged (compare `gh api repos/<test repo>/branches` and its settings before and after).
- **Nobody else can link.** A signed-in person who isn't an operator or a test person is refused at the link (`REPOSITORY_REQUESTERS`).
- **The switch.** With `EXISTING_REPOSITORIES` off on a later deploy, the gateway's upstream routes answer as missing ones. Not part of the pass; noted if seen.

## Success

E10 passes when steps 1 to 5 each pass on staging, in one run, recorded with dates, IDs, statuses and SHAs in `docs/spikes/existing-repo-e10-results.md`, and the log check finds nothing. Step 1 passing also closes spike E1d for public repositories. A failure at any step is recorded with its reason and stops the run there; a failure of step 1's fork returns question 2 to the owner.

## After the run

- The test pull requests stay on the test repository; they're the test user's. Close the open one by hand.
- **Delete the throwaway test repository** (owner, in its Settings → Delete this repository), once the results are recorded and the copy has been seen archived. Podster then reads the upstream as gone, which changes nothing more: the link is already suspended. Uninstall `podster-staging-upstream` from the test account too, if step 5 didn't leave it uninstalled.
- The copy is archived, and Podster deletes it 7 days later, unless the App was reinstalled.
- `EXISTING_REPOSITORIES` stays on for `operators,test-people` until the architect or the owner says otherwise.
- Not covered by E10: private repositories (E1b), the upstream App's webhooks (unrouted), the upstream deleted, archived or made private, and a renamed default branch. Each is in section 7's table and E8's tests, not on staging.
