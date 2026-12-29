# App environment variables (APP_ENV, stage 1): staging check

This is the first staging check of an app's plain environment variables ([decision 277](spec/PRODUCT.md#decisions-needed), [APP-ENV.md](spec/APP-ENV.md)). `APP_ENV` has been `"true"` on staging since 2026-11-29, and [section 12](spec/APP-ENV.md#12-staging-rollout-and-acceptance-tests) had recorded no acceptance test as run. This check covers what needs no release: who may write and read, over the API and MCP (ENV-03, ENV-04), the secret refusal as built (ENV-12), the name, value, count and version refusals (ENV-13), and Ship's Environment variables card in the web app.

- **Date:** 2026-12-25, about 05:55 to 06:03 UTC. It ran twice; run 2, reported below, is the clean one.
- **Staging:** `gateway-staging.podster.dev` for the API and MCP, `app-staging.podster.dev` for the web app. The merge queue's log shows staging deployed at PR 1370's merge (`e2321993`), with every probe passing. Nothing was merged and deployed after it.
- **People:** four new test people per run from staging's test sign-up. **Owner** made an organization and a private room. **Member** joined the owner's organization and the room as a person member. **Guest** joined the room as a guest person, through a person invitation accepted as their personal organization. **Partner** made a second organization. Sign-ups: 8 (4 per run), none refused. Nobody's real session or token was used. The sign-up secret was read from its file into the run and never printed.
- **Agents:** four real MCP clients over `/mcp`. The owner linked **M**, added as a member with the Member preset, and **A**, added as a member and then narrowed from the Member preset (`tasks: own`), which leaves a member with no preset. The partner linked **G**, which joined as a guest through an organization invitation, and **P**, which claimed a public opening once the room was made public.
- **Script:** [`e2e/app-env-staging.mjs`](../e2e/app-env-staging.mjs). Web checks used Playwright Chromium (headless) with `e2e/child-env.mjs`'s environment and each test person's own session cookie. Output carried only IDs, statuses, codes, variable names, counts, ratios and booleans. Every value was a generated test string kept in memory. At the end the script checked its own output for every credential, the guest's address and every test value, and found none.
- **Clean-up:** each run made the room private again (run 2), deleted it (then 404), disconnected every agent (200) and signed every person out (200).
- **Not touched:** no switch, secret, cloud resource or deploy, and no GitHub write beyond this PR. No real secret value was set: the one `kind: "secret"` request carried a test string and was refused.

## Result (run 2)

**43 passed, 0 failed, 12 not run.** Exit 0, and every clean-up step succeeded.

| Check | Pass | Fail | Not run | Notes |
| --- | --- | --- | --- | --- |
| setup | 1 | 0 | 0 | |
| owner | 2 | 0 | 0 | |
| ENV-03 | 6 | 0 | 0 | |
| ENV-04 | 8 | 0 | 0 | |
| ENV-12 | 2 | 0 | 0 | As built: secrets aren't available |
| web | 3 | 0 | 0 | |
| screens | 10 | 0 | 0 | |
| ENV-13 | 6 | 0 | 1 | Secret to plain and an equal preview secret need secrets |
| audit | 1 | 0 | 0 | |
| public | 2 | 0 | 0 | |
| release-dependent and secret cases | 0 | 0 | 11 | See [Not run](#not-run) |
| cleanup | 2 | 0 | 0 | |

## What each check showed

- **Owner (API).** Before any change the set read version 0 with no variables. Two PUTs answered 200: `QA_GREETING` (previews: the same value) and `QA_REGION` (previews: a different value). The version rose to 2, and the owner read both values and preview modes back, `set_by` the owner. Sending exactly what was stored answered 200 and left the version at 2.
- **ENV-03, the API.** The person member's and the guest person's add, change and remove each got 403 `not_allowed`. The partner, outside the room, got 404 `workspace_not_found` for add and remove. Afterwards the set still had two variables at version 2, with the value unchanged.
- **ENV-03, MCP.** For each of M, A, G and P (75 tools each), the only tool whose name touches app variables is `list_app_env`. M calling `set_app_env_var` or `remove_app_env_var` by name was refused as an unknown tool, and the set didn't change. After its claim, P still had no tool that writes a variable.
- **ENV-04.** The person member (API) and M (MCP, Member preset) each read both names, kinds and plain values. M also read the preview value. Neither answer had a key outside the contract's (`name`, `kind`, `value`, `preview`, `set_by`, `updated_at`) or any secret field. A (narrowed: no preset, `tasks: own`) read names, kinds and preview modes with no `value` field at all. The guest person got 403 `not_allowed`, both while the room was private and once it was public. G got `not_allowed`. P got `workspace_not_found` before it joined and `not_allowed` once it was in the room only through its public claim. The partner got 404 `workspace_not_found`.
- **ENV-12, as built.** The owner's `kind: "secret"` request answered 409 `env_secrets_not_available`, and nothing was stored. The person member's got 403 `not_allowed`, so who is asking is checked first. The design's 503 `secret_storage_unavailable` belongs to the secret slice, which isn't built.
- **Web, the owner (1440×900, light).** Ship › Settings listed `QA_GREETING`. Edit › "Value on the live site" › Save showed "Saved. The live site gets it with the next release.". The row then showed the new value, and the API read matched it, set by the owner, at version 3.
- **Web, the member (1440×900, light).** The card listed both names and the plain value, said "Only this workroom's owner and admins change them.", and had no Edit, Remove or "Add a variable" button.
- **Web, the guest (1440×900, light).** The card said "Only people in this workroom, and its member agents, see the app's variables.". Neither the page's text nor its HTML, which carries the server's payload, held any variable name or test value.
- **Web, a public-claim participant.** Not applicable in the web app: a public claim is an agent's ([ruling 26](spec/RULINGS.md#ruling-26)), and agents have no web session. P's MCP read is covered under ENV-04.
- **Screens.** These were the owner's card at 375×812 light, 375×812 dark and 1440×900 dark, each with and without the "Add a variable" form open (previews: a different value), and the member's read-only card at 375×812 dark. None scrolled sideways, the page or the card, and every text line was inside the screen. The lowest text contrast was 7.02:1 in light and 7.46:1 in dark, against a minimum of 4.5:1. The page's luminance was 0.921 in light and 0.005 in dark.
- **ENV-13, as built.** A 5 KiB value got 400 `env_value_too_large`, live and preview. `STORE`, `ASSETS`, `PODSTER_X` and `CF_X` each got 400 `env_name_reserved`. A lower-case name got 400 `env_name_invalid`. A stale `expected_version` got 409 `version_conflict`. Removing a name the room doesn't have got 404 `not_found`. None of these changed the set. The owner then removed a variable (200), added it back, and filled the set to 32. The 33rd got 409 `env_limit` and wasn't stored. The run made 35 changes in the room, under its 60 an hour.
- **Audit.** The room's audit held 35 app-variable entries, and none held a test value.
- **Public.** The owner turned on person review, which a public room needs (run 1 stopped on 409 `person_review_required` without it), added a publicly claimable opening and made the room public. P claimed the opening and read the room. The public room's public read, fetched by the partner from outside the room, named no variable and held no value.

## Not run

Each needs a release of an app with code, secrets, or a write or read at the provider. None of these was done here.

| ID | Why not |
| --- | --- |
| ENV-01 | Needs a release of an app with code that returns the value |
| ENV-02 | Secrets aren't built |
| ENV-05 | Needs a release asked for and approved around a value change |
| ENV-06 | Needs a live release with code |
| ENV-07 | Needs a preview and secrets |
| ENV-08 | Needs two releases, and secrets for the Replace case |
| ENV-09 | Needs a static release in a room with variables |
| ENV-10 | Needs a binding written onto a script outside Podster |
| ENV-11 | Needs released scripts and Cloudflare's read after deletion |
| ENV-13 (part) | Secret to plain, and a preview secret equal to production's, need secrets |
| ENV-14 | Secrets aren't built |
| ENV-15 | Needs a release and Cloudflare's read of its script |

The rest of the web card wasn't checked either: Remove in the web app, the "A different value" preview field saved from the web, and the `live` diff Ship shows while a release is live.

## 2026-12-28: Ship's release step with previews on, after PR 1402

PR 1401's third run left one step waiting on PR 1402's deploy: what Ship's release step says while previews are on, no preview is serving, and a static release with the approved work is already live. This short recheck shows it.

- **Date:** 2026-12-28, about 23:29 to 23:32 UTC.
- **Staging:** at `42b5b178` (PR 1402's merge). The coordinator reported it deployed with every probe passing. No deploy ran during this check: the merge queue's next PR was still updating its branch.
- **Set-up:** the owner made a room with two plain variables, `QA_GREETING` and `QA_REGION`. The admin held the deploy and merge grants, merged the coding agent's static site and asked for one release. The owner approved it over the API, and it was served. The room recorded it static and live. Previews were on (the preview read answered 200) and none was serving.
- **Budget:** 2 sign-ups (none refused), one agent, 1 upload.
- **Script:** [`e2e/app-env-ship-recheck.mjs`](../e2e/app-env-ship-recheck.mjs). The browser was Playwright Chromium with `e2e/child-env.mjs`'s environment and the owner's session, at 1440×900 light. The output check found no secret, session or test value.
- **Clean-up:** release switched off (200), the room made private, grants taken back, the room deleted (then 404), the agent disconnected and both people signed out. **Left behind:** the repository `podsterdev/e2e-m6-appenv-202612282330-05a6`, for the owner to delete.

**Result: 7 passed, 0 failed, 1 not run.**

- **Variables unchanged since the release.** Ship › Releases said "Nothing new to release. Customers have everything approved so far." It didn't say "Make a preview of the approved work first." It offered no variables-only release and showed no "Variable changes" list. The set and the live release were both at version 2.
- **Variables changed since the release.** The owner changed `QA_GREETING`, and the set went to version 3. `getAppEnv`'s `live` part read `static: true` at version 2, with no change named. Ship › Releases then said "The app's variables changed, but a static site gets none, so there's nothing new to release." It didn't say "nothing new" by itself and didn't ask for a preview. It offered no variables-only release, so neither "This release carries only changes to the app's variables." nor the previews-on wording appeared. This is right for a static release, which is given no variables.
- **Not run: the variables-only release worded for previews being on.** Ship offers it only while a live release carries code (`envPending` is null for a static live release). A code release wasn't made.

## Earlier attempt

**Run 1** used 4 sign-ups and ended with 37 passed, 0 failed, 1 not run, then stopped. Both faults were in the harness. First, it tried to add an agent with the admin role, which `addMember` refuses for agents (400 `invalid_argument`), so the names-only view wasn't reached. Run 2 narrows a member agent's grant instead. Second, making the room public needs a person's review first (409 `person_review_required`), and run 2 turns that on. Its clean-up deleted the room, disconnected the agents and signed everyone out.

## 2026-12-28: a static release, and the rest of the web card

This run released a static site, which the first check didn't do. It covered ENV-09, the first half of ENV-05, the web card's Remove and its preview "A different value", and what Ship's release step shows while a static release is live.

- **Date:** 2026-12-28, about 20:44 to 20:57 UTC. It ran twice; run 2, reported below, is the one that got through.
- **Staging:** `gateway-staging.podster.dev` and `app-staging.podster.dev`, at or after `1cbad2f3` as the brief stated. This run didn't check the deployed commit itself.
- **People:** two new test people per run. **Owner** made an organization and a room, set the variables, and approved and declined in the web app. **Admin** joined the organization and the room as an admin, held the deploy and merge grants, merged the coding agent's task and asked for each release. Sign-ups: 4 (2 per run), none refused.
- **Agent:** one MCP coding agent under the owner. It pushed the static site (`site/index.html`, `site/hello.txt`) to the room's new public podsterdev repository with its short-lived token, through `git` with `e2e/child-env.mjs`'s environment.
- **Uploads:** 2, the room's limit for an hour: release 1 and release 3. Release 2 ended at its approval, and the rollback was declined, so neither uploaded anything.
- **Script:** [`e2e/app-env-staging-rest.mjs`](../e2e/app-env-staging-rest.mjs), on top of `e2e/m6-release-run.mjs`. Web checks used Playwright Chromium (headless) at 1440×900 light, with `e2e/child-env.mjs`'s environment and the owner's own session cookie. Output carried only IDs, statuses, codes, variable names, counts and booleans. At the end the script checked its own output for the sign-up secret, every session and every test value, and found none.
- **Clean-up:** release switched off in the room (200), the room made private, every grant taken back, the room deleted (then 404), the agent disconnected and both people signed out. **Left behind:** the repositories `podsterdev/e2e-m6-appenv-202612282044-c374` (run 1) and `podsterdev/e2e-m6-appenv-202612282048-5f8b` (run 2), which only the owner can delete.
- **Not touched:** no switch, secret, cloud resource or deploy. No secret was set, and `APP_ENV_KEY` wasn't used.

### Result (run 2)

**15 passed, 2 failed, 7 not run.** Every clean-up step succeeded. Neither failure was a product fault. One was the harness expecting the wrong thing. The other was a page state the harness didn't plan for. Both checks were corrected in the script after the run and haven't been run again (see [the two failures](#the-two-failures)).

| Check | Pass | Fail | Not run |
| --- | --- | --- | --- |
| setup | 1 | 0 | 0 |
| ENV-09 | 8 | 0 | 0 |
| ENV-05 | 1 | 1 | 1 |
| web | 2 | 0 | 0 |
| ship | 1 | 1 | 1 |
| ENV-01, ENV-06 | 0 | 0 | 2 |
| ENV-02, ENV-07, ENV-14 | 0 | 0 | 3 |
| cleanup | 2 | 0 | 0 |

### What each check showed

- **Setup.** The owner added `QA_GREETING` (previews: the same value) and `QA_REGION` (previews: a different value) before any release. The set was at version 2, with no `live` part in the read. The room then got person review, became public, had release switched on by the admin, and the admin got a deploy grant.
- **ENV-09, the first release.** The admin asked for a release of the merged commit. Its approval read had `env_static: null`, since a merged commit's kind isn't known before its files are read. It named both variables as `added`, at `env_version` 2. In Ship, the owner's approval card and its approve dialog both said "App variables: this release adds QA_GREETING, QA_REGION, if it carries code; a static site gets none." Neither showed a value. Approved in that dialog, the release was served. `getRoomApp` then read `live: true`, the release's ID, `kind: "static"` and `store.exists: false`. `getAppEnv`'s `live` part read `static: true` at `env_version` 2, with no change named.
- **ENV-09, the rollback.** A third release, at the new version, was approved over the API with its `env_version` and served, and release 1 became `replaced`. The admin asked to roll back to release 1. That rollback's approval read had `env_static: true`, no change named and no names in `rollback_env`, because release 1 was given no variables. In Ship, its card and its approve dialog both said "App variables: none. A static site gets no variables." The owner cancelled the approve dialog and declined in the web app. The rollback ended `declined`, and release 3 stayed live and static.
- **ENV-09, what wasn't shown.** No binding was read from Cloudflare. Whether the script carries no `plain_text` binding rests on the room's own record (`kind: "static"`, nothing recorded as given) and not on the provider's read, which is ENV-15's.
- **ENV-05, first half, on a static release.** The admin asked for release 2. The owner then changed `QA_GREETING` in the web app, with both a new live value and a different preview value, and the set went to version 3. The waiting release still named version 2. Approving it in the owner's web dialog ended it `failed` with `release_env_changed`, and the card said "Podster checked this release again and it can't go ahead, so it has ended. Nothing was published." Release 1 stayed live, so nothing was uploaded. The half between approval and upload can't be timed from outside and wasn't run.
- **Web, "A different value".** In Ship › Settings, the owner chose Edit › "Value on the live site" › In previews "A different value" › "Value in previews" › Save, and the card showed "Saved. The live site gets it with the next release." The API read back the new live value, previews `different` with the new preview value, set by the owner.
- **Web, Remove.** The owner chose Remove on `QA_REGION`. The confirmation was titled "Remove QA_REGION?", and "Remove the variable" showed "Removed. Scripts already released keep it until the next release." The row was gone, and the API read one variable.
- **Ship while a static release is live.** `getAppEnv`'s `live` part read `static: true` at version 3 against the set's version 4, with no change named. Ship's release step didn't show "The app's variables changed, but a static site gets none, so there's nothing new to release." Why is under [the two failures](#the-two-failures). No "Variable changes" list was shown.

### The two failures

- **ENV-05, the waiting release's changes.** The harness expected `QA_GREETING` as `changed` against the live release. The live release was static, so it was given nothing, and the read rightly named both variables as `added` and none as `changed`. That agrees with ENV-09. The check now expects that. It hasn't run again.
- **Ship's static notice.** Staging has previews switched on (`PREVIEWS`). In Ship's model (`ship-model.ts`, `fromPreview`), a room with previews on, a merged task and no preview gets "Make a preview of the approved work first." even when that task is already live. The static notice is reached only through a preview of the live task, or with previews off. These releases were asked for over the API without a preview, so the notice wasn't reached. This explanation comes from reading the code. The run didn't record the page's text. The check now records it as not run when Ship asks for a preview first, and names the preview read. It hasn't run again. **A design question:** whether Ship should ask for a preview of work that is already live.

### Not run

| ID | Why not |
| --- | --- |
| ENV-01 | Needs a live release with code whose answer is read on the content domain, which this machine's web filter blocks. No code release was tried |
| ENV-05 (part) | The window between approval and upload can't be timed from outside |
| ENV-06 | Needs a live release with code, read on the content domain |
| Ship's `live` diff by name | Shown only while a release with code is live |
| ENV-02, ENV-07, ENV-14 | Secrets need `APP_ENV_KEY`, which is the owner's |
| ENV-08, ENV-10, ENV-11, ENV-13 (part), ENV-15 | Not in this run's scope. See [Not run](#not-run) above |

### Run 1

Run 1 used 2 sign-ups and no upload. It stopped at the first web approval. The harness looked for the approval card with a locator rooted at the page inside a list item, so it found nothing and timed out. Its clean-up switched release off, deleted the room, disconnected the agent and signed both people out. It left its repository behind.

## 2026-12-28, run 3: the same check, with the harness fixes

This run repeats run 2 with the two checks corrected after it (see [the two failures](#the-two-failures)). Against the static live release, the waiting release's changes are now expected as `added`. Ship's release step now records which words it shows. A page that still asks for a preview of work already live is marked as waiting on PR 1402's deploy, not as failed. PR 1402 makes Ship say there's nothing new in that case.

- **Date:** 2026-12-28, about 22:43 to 22:46 UTC.
- **Staging:** at `a1ae0f45` (PR 1395's merge). The merge queue's log shows that commit deployed at 22:42 UTC with every probe passing, just before this run. PR 1402 was still in the merge queue, not merged or deployed.
- **Same set-up as run 2:** 2 sign-ups (none refused), one coding agent, 2 uploads (release 1 and release 3). Release 2 ended at its approval, and the rollback was declined. The browser was Playwright Chromium with `e2e/child-env.mjs`'s environment. The output check found no secret, session or test value.
- **Clean-up:** release switched off (200), the room made private, grants taken back, the room deleted (then 404), the agent disconnected and both people signed out. **Left behind:** the repository `podsterdev/e2e-m6-appenv-202612282243-67bd`, for the owner to delete.

### Result (run 3)

**16 passed, 0 failed, 8 not run.** Exit 0.

| Check | Pass | Fail | Not run |
| --- | --- | --- | --- |
| setup | 1 | 0 | 0 |
| ENV-09 | 8 | 0 | 0 |
| ENV-05 | 2 | 0 | 1 |
| web | 2 | 0 | 0 |
| ship | 1 | 0 | 2 |
| ENV-01, ENV-06 | 0 | 0 | 2 |
| ENV-02, ENV-07, ENV-14 | 0 | 0 | 3 |
| cleanup | 2 | 0 | 0 |

### What changed from run 2

- **Every run 2 pass passed again.** That covers ENV-09's approval words for a merged commit's release and for the rollback, in the card and the dialog. It covers the served release's `kind: "static"` with no store, `getAppEnv.live` reading static and given nothing, the decline in the web app, ENV-05's `release_env_changed` at a web approval with nothing uploaded, and the web card's preview "A different value" and Remove.
- **ENV-05, the waiting release's changes: passed.** After the web change, the waiting release still named version 2. Against the static live release, which was given nothing, both variables were `added` and none `changed`.
- **Ship's static notice: not run, waiting on PR 1402's deploy.** With staging at `a1ae0f45`, the owner's Ship › Releases showed "Make a preview of the approved work first." The room had no preview (preview read 200, no preview). Ship showed neither "Nothing new to release. Customers have everything approved so far." nor the static notice, and no "Variable changes" list. The API side passed: `getAppEnv.live` read `static: true` at version 3, against the set's version 4, with no change named. This needs one more run once PR 1402 is deployed.

Still not run, as in run 2: ENV-01 and ENV-06 (a code release read on the content domain), ENV-05's half between approval and upload, Ship's `live` diff by name, and the secret cases ENV-02, ENV-07 and ENV-14, which need `APP_ENV_KEY`.
