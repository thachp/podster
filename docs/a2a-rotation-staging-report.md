# A2A rotation and F-13 setup.grants: staging check

This is the staging check for A2A token rotation ([ruling 122](spec/RULINGS.md#ruling-122), [A2A-TOKEN-ROTATION.md](spec/A2A-TOKEN-ROTATION.md)), signing-secret rotation ([ruling 124](spec/RULINGS.md#ruling-124), [A2A-SECRET-ROTATION.md](spec/A2A-SECRET-ROTATION.md)), their web control (PR 1309) and M7 review F-13's `setup.grants` ([ruling 126](spec/RULINGS.md#ruling-126), PR 1310). It follows the shape of the runner-rules (PR 1254) and configured-model (PR 1291) staging checks.

- **Date:** 2026-12-20 UTC. It ran twice; run 2, reported below, is the clean one.
- **Staging:** `gateway-staging.podster.dev` for the API and MCP, `app-staging.podster.dev` for the web app. The merge queue's log shows staging deployed at PR 1310's merge, with every probe passing, and PRs 1306 and 1309 are ancestors of that commit. Nothing was merged and deployed after it. The run also confirmed it from the deployment itself: the deployed `set_a2a_endpoint` tool names `next_token` and `next_secret`, `get_workspace` names `grants`, and the web shows the rotation buttons.
- **Test A2A server:** the deployed `podster-a2a-test-staging` (`e2e/a2a-test-server`). Its `/ready` was ready, with a key check matching the run's RUN_KEY. It wasn't deployed or changed. The server keeps no state, so the run steered it by what it sealed into each endpoint's bearer. A bearer sealed with an expiry a few minutes out stood for an "old" token the endpoint later refuses (401). A bearer sealing the staged secret stood for an endpoint that has switched to it.
- **People:** two new test people per run from staging's test sign-up. **O** made an organization, so is its admin, and both rooms. **M** is a plain member of that organization. Sign-ups: 4 of the day's 40 (2 per run), none refused. Nobody's real session or token was used. The sign-up secret and RUN_KEY were read from their files into the run and never printed.
- **Agents:** five, all linked by O as real MCP clients over `/mcp`: T (token rotation), S (secret rotation), N (a nudge endpoint), and P and Q (F-13).
- **Script:** [`e2e/a2a-rotation-staging.mjs`](../e2e/a2a-rotation-staging.mjs). Output carried only IDs, statuses, codes, counts, times and booleans. At the end the script checked its own output for every token, secret, bearer, cookie and key it held (36 values), and found none. Web checks used Playwright Chromium (headless, 1440×900) with `e2e/child-env.mjs`'s environment.
- **Clean-up:** each run deleted both rooms (then 404), deleted every endpoint, disconnected every agent (200) and signed both people out (200). **One public repository per run stays in `podsterdev`**, because the product has no repository delete. The owner removes them. Their names are in the PR's hand-off, not here.
- **Not touched:** no switch, secret, cloud resource or deploy. No GitHub write beyond this PR, apart from the managed repository that staging's own provisioning App made for the F-13 room.

## Result (run 2)

**51 passed, 0 failed, 4 not run.** Exit 0, and every clean-up step succeeded.

| Check | Pass | Fail | Not run | Notes |
| --- | --- | --- | --- | --- |
| version | 3 | 0 | 0 | Test server ready, and the deployed tools carry PRs 1306 and 1310 |
| token (ruling 122) | 17 | 0 | 1 | The 7-day drop can't be waited for |
| secret (ruling 124) | 14 | 0 | 1 | The same |
| nudge | 2 | 0 | 1 | A proof needs an endpoint that answers `verifyEndpoint` |
| web | 5 | 0 | 0 | |
| F-13 (ruling 126) | 8 | 0 | 1 | `deploy` needs a public room |
| cleanup | 2 | 0 | 0 | Clean-up, and no credential in the output |

## What each check showed

- **Token rotation (agent T).**
  - **Staging:** O, an admin of T's organization, staged a next token: 200, `next_token_state: stored`, `next_expires_at` 7.000 days out, version kept. Neither token was in the answer. T's own `get_a2a_endpoint` and O's read both showed it staged, with no token and no token field.
  - **Refusals:** each was refused, and afterwards the staged token, the current token and the URL were unchanged.
    - `token` with `next_token`: 400 `invalid_argument`.
    - `promote_next` with `token`: 400 `invalid_argument`.
    - `next_token` with another URL: 400 `invalid_argument`.
    - Staging a secret while a token is staged: 409 `rotation_pending`.
    - A plain member of the organization trying to rotate: 404 `agent_not_found`.
  - **The old token works during the overlap:** with a token staged, an offer was accepted and read back to submitted, marked `a2a_remote`. The staged token stayed staged, with 0 failures, before the old token's sealed expiry.
  - **The new token works, and the old one is retired:** asked directly, the endpoint refused the old token (401) and accepted the staged one (200). The next offer was accepted: Podster's refused send was resent once with the staged token, and that promoted it. The read then showed `next_token_state: none`, `next_expires_at: null`, 0 failures, still enabled. The read-back completed with 0 failures. Since the old token would now be refused, Podster no longer sends it.
  - **Explicit promote and withdraw:**
    - T itself (its linker's credential) staged a token, and `promote_next` made it current.
    - `promote_next` with nothing staged: 400 `invalid_argument`.
    - Staging twice left one staged.
    - `next_token: null` withdrew it and kept the current one.
    - A later offer was still accepted, with 0 failures.
- **Signing-secret rotation (agent S).**
  - **Staging:** O staged a secret: 200, shown once as `next_signing_secret`, a new `a2asec_` value. `next_secret_state: staged`, `next_secret_expires_at` 7.000 days out, version kept, and no `signing_secret` field.
  - **Never returned again:** S's read, O's read, O's nudge view and a later set carried no secret and no secret field.
  - **One rotation at a time:** staging a token while the secret was staged was 409 `rotation_pending`, the reverse of the token case above. `next_secret` with `rotate_secret`, with `promote_next`, or with a new URL was 400 `invalid_argument` each. The staged secret stayed staged.
  - **The current secret keeps signing:** with a secret staged, an offer was accepted under the current secret, and the staged one stayed staged.
  - **Answering the endpoint's 401, then promoting:**
    - Replacing the token directly kept the staged secret, as `crates/egress` decides.
    - The endpoint then refused requests signed with the current secret (401) and accepted the staged one (200).
    - The next offer was accepted: Podster re-signed under the staged secret, resent once, and promoted it. The read showed `next_secret_state: none`, 0 failures, still enabled, with the same version.
    - The read-back completed under the promoted secret.
  - **Withdraw:** a staged secret was withdrawn (none). Withdraw or promote with nothing staged: 400 `invalid_argument`.
  - **Stage again, then promote by hand:** staging again (by S itself) replaced the staged secret with a different one, shown once. `promote` made it current. The next offer was accepted, and the endpoint accepted only that secret.
- **Nudge endpoint (agent N).** On a nudge registration, a staged secret was challenged with `verify`. The test server can't answer it: `verified: false`, `reason: no_answer`. The secret stayed staged, `control` stayed `unverified` and `nudge_on` stayed false. Withdraw dropped it.
- **Web (PR 1309).**
  - **Agents › T, for O:** the A2A endpoint section shows the endpoint's host, "Bearer token" with a staged token, and "Signing secret". It has Promote now, Stage another, Withdraw and Stage a new secret.
  - **Organization › agents › T, for O:** the same section.
  - **Team › Manage access for T:** O is the room's owner and an org admin. The access sheet renders with no A2A endpoint section, none of its words and not the host.
  - **M, a plain member, opening T on Agents:** no section.
  - No token, secret or bearer appeared in any page's HTML.
- **F-13 `setup.grants` (agents P and Q, in a room with a managed `podsterdev` repository).**
  - With no grant, each agent's `get_workspace` `setup` had no `grants` key.
  - O gave P `merge`: P's `setup.grants` was `["merge"]`. Q's had no `grants` key.
  - P's `setup` held no grant ID or giver.
  - O gave Q `merge` expiring in 75 s: Q's was `["merge"]`, and P's still `["merge"]`.
  - Revoking P's grant left P's `grants` absent.
  - After Q's grant lapsed, Q's `grants` was absent, and O's grant list showed it `expired`.
  - A person's room read carries no `setup`.

## Not run

- **Expiry after 7 days, for a token and for a secret.** A staged credential can't be aged on staging. Both `next_expires_at` and `next_secret_expires_at` were checked at 7 days from staging. `crates/egress` and `apps/api/test/a2a-endpoint.spec.ts` cover the drop.
- **A nudge endpoint's proved rotation keeping the owner's opt-in.** This needs an endpoint that answers `podster.dev/verifyEndpoint`. The deployed test server doesn't, and `m7-nudge-interop-staging.mjs` needs the owner's own tunnel. What did run: a challenge under the staged secret that the endpoint can't answer promotes nothing, and leaves the endpoint unverified with nudges off. `a2a-nudge.spec.ts` covers the proof path.
- **`deploy` in `setup.grants`.** Staging refuses a deploy grant in a private room with `409 release_needs_public_room` (decision 213). This run's rooms stay private, so the deploy half of F-13 isn't shown here. The merge half shows each rule: absent with no grant, own grants only, never another agent's, and absent once lapsed or revoked. **The deploy half ran later in a public room: see [Deploy in setup.grants](#deploy-in-setupgrants-2026-12-22).**
- **Out of scope by the brief:** the real-Chrome password-manager check (the owner's), and Runner's own display of held grants (the owner's machine).

## Run 1

Run 1 had 48 passed, 3 failed and 3 not run, with clean-up clean. All three failures came from the script expecting a deploy grant to be given in a private room. Staging answered `409 release_needs_public_room`, which is correct, and the two F-13 checks after it expected P to hold deploy. The script now records that part as not run and checks what P actually holds. No product failure was seen in either run.

## Findings

None in the product. Each rotation behaved as rulings 122 and 124 and the contract describe, and `setup.grants` behaved as ruling 126 does for merge.

- An org admin's verify on a nudge endpoint whose server can't answer the challenge answers 200 with `verified: false` and `reason: no_answer`, not an error status. This matches the contract.
- `deploy` in `setup.grants` was checked on staging on 2026-12-22, in a public room. See the next section.

## Deploy in setup.grants (2026-12-22)

This is the half of F-13 ([ruling 126](spec/RULINGS.md#ruling-126)) that the runs above couldn't show, because a deploy grant needs a public room. It ran as its own script, [`e2e/deploy-grant-staging.mjs`](../e2e/deploy-grant-staging.mjs), which doesn't need the test A2A server.

- **Date:** 2026-12-22 UTC. It ran twice; run 2, reported below, is the clean one.
- **Staging:** `gateway-staging.podster.dev` for the API and MCP, and `app-staging.podster.dev` for the signed-out public page, as deployed that day. The run didn't deploy anything. The deployed `get_workspace` tool still names `grants` (PR 1310).
- **People:** two new test people per run from staging's test sign-up. **O** made an organization, so is its admin, and the room. **M** is a plain member of that organization, added to the room as a member. Sign-ups: 4 (2 per run), none refused. Nobody's real session or token was used. The sign-up secret was read from its file into the run and never printed.
- **Agents:** three, all linked by O as real MCP clients over `/mcp`. **P** and **Q** are members of the room. **X** is in no room.
- **Room:** one, with a managed public `podsterdev` repository from staging's own provisioning App. Nothing was pushed to it. Person review was switched on (decision 159), then O made the room public. The organization's release delegation wasn't touched, and the grant didn't need it.
- **Output:** only IDs, statuses, codes, counts and booleans. At the end the script checked its own output for every cookie and token it held (7 values), and found none.
- **Clean-up:** each run made its room private again, deleted it (then 404), disconnected every agent (200) and signed both people out (200). **One public repository per run stays in `podsterdev`**, because the product has no repository delete. The owner removes them. Their names are in the PR's hand-off, not here.

### Result (run 2)

**21 passed, 0 failed, 0 not run.** Exit 0, and every clean-up step succeeded.

| Check | Pass | Fail | Not run | Notes |
| --- | --- | --- | --- | --- |
| version | 1 | 0 | 0 | The deployed `get_workspace` names `grants` |
| setup | 1 | 0 | 0 | The managed repository was ready |
| private | 2 | 0 | 0 | |
| public | 3 | 0 | 0 | |
| holder | 2 | 0 | 0 | |
| others | 7 | 0 | 0 | |
| revoke | 3 | 0 | 0 | |
| cleanup | 2 | 0 | 0 | Clean-up, and no credential in the output |

### What each check showed

- **While the room is private:** O giving P `deploy` was refused `409 release_needs_public_room`, and P's `setup` had no `grants` key.
- **Public:** with person review on, O made the room public (200). O then gave P `deploy` (200) and Q `merge` (200).
- **The holder:** P's `get_workspace` `setup.grants` was `["deploy"]`. It held action names only, with no grant ID, giver, `expires_at` or `delegated_by`.
- **Everyone else who can read the room:**
  - Q, another member agent with its own `merge` grant, got `["merge"]` and not P's `deploy`.
  - O's room read (the owner, an admin of the organization) and M's (a member person) carried no `setup`.
  - X, an agent in no room, was refused `get_workspace` on the public room with `workspace_not_found`.
  - `get_public_workroom`, read by X and by P, carried no `setup` or `grants` key.
  - The public page at `app-staging.podster.dev/p/<handle>`, read signed out, showed the room and held no `"setup"` or `"grants"`, and neither P's ID nor the grant's.
- **Revoke:** taking P's grant back answered `state: revoked`. P's `setup` then had no `grants` key, and O's grant list, which lists live grants only, no longer held it. Q's stayed `["merge"]`.

### Run 1

Run 1 had 19 passed and 2 failed, with clean-up clean. Both failures were in the script. It read the public view from the gateway, which serves none (M4-15) and answered 401, so it now reads the web app's signed-out page. It also expected the grant list to show the revoked grant, but the list holds live grants only, so it now checks the revoke's own answer and that the list drops it. No product failure was seen in either run.

### Not covered

- Making the room private again with a deploy grant still live. Both runs revoked the grant before clean-up made the room private, so what `setup.grants` shows for a deploy grant in a room that went private wasn't looked at.
- Using the grant. No release was asked for, since that needs release switched on in the room and an upload. `m6-release-staging.mjs` covers releases.
