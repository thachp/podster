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
