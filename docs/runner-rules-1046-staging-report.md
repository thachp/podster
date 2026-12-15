# Issue 1046 Runner rules staging check

This is the staging check for [issue 1046](https://github.com/thachp/podster/issues/1046), Runner room rules and site requests, after PR 1252 switched the gateway's `RUNNER_ROOM_RULES` and `RUNNER_SITE_REQUESTS` on for staging ([ruling 113](spec/RULINGS.md#ruling-113)). Staging was deployed at `ea3f0151`. It checks what a deployment can show without a live Runner. RP-16, the live Runner run, is the owner's machine's and isn't covered here.

- **Date:** 2026-12-15, about 02:40 to 03:00 UTC.
- **Staging:** `gateway-staging.podster.dev` for the API and agents, and `app-staging.podster.dev` for the web.
- **Script:** [`e2e/runner-rules-1046-staging.mjs`](../e2e/runner-rules-1046-staging.mjs), run from `e2e` with `PODSTER_E2E_SIGNUP_SECRET` set. It never prints the secret. It signs up three test people and cleans up after itself. The output carries only IDs, statuses, codes, counts and booleans. The two test hosts are fixed values that are never printed. The web checks use Playwright Chromium with `e2e/child-env.mjs`'s environment.
- **No deploys, switch changes, GitHub writes or cloud changes** were made.

## Set-up

- The **owner** made an organization and a room in it.
- The **member** joined the owner's organization as a plain member and the room as a person.
- The **outsider** has an organization of their own and isn't in the room.

The owner connected four agents and added each one to the room as a member:

- **A** connects through hosted MCP.
- **F** is a plain Agent Auth client, not a Runner pairing.
- **X** is a Runner pairing holding `get_runner_rules`, `confirm_runner_rules`, `request_runner_site` and `close_runner_site_request`.
- **X2** is a Runner pairing holding none of those tools, which is how an older pairing looks.

**A Runner pairing could be made on staging.** The owner started each pairing. The script then redeemed the code with its own host key, registered the one agent on the paired host with `@auth/agent`, and the owner activated it. This is the same flow as `work-log-980-w7b-staging.mjs`. It used no owner machine, no keychain and no secret other than the sign-up secret. As a result, the Pending row and the filed, declined and closed site requests were all checked against real staging state.

## Result

Run 4, of the committed script, was clean: **42 passed, 0 failed**, exit 0. Its IDs were room `ws_5e7eb6229b6b43e490be301656deacf0`, A `agt_4717b0ec32d3489a9f6317901309fd97`, F `agt_60f4b64737c4b3d5a29d1bb4bb317015`, X `agt_776bddebda094f34909553882c03e4e7` and X2 `agt_949501230db5462cb0f6f698a0dac38f`. Run 3 (room `ws_42e20b045205452a8e59c0882d946559`) gave the same 42/0, before two CI fixes: renaming the pairing helper's shadowing names, and comparing the shown site as a whole line rather than a substring.

| Check | What | Passed |
| --- | --- | --- |
| RR-01 | The owner sets the rules and reads them back. The revision goes 0 → 1 and the policy version moves. Saving the same rules keeps revision 1. A stale version gets `version_conflict`. An unknown field and a bad host each get `invalid_argument`. | 4/4 |
| RR-02 | `listRunnerRulesStatus` shows four Pending rows with no machine fields. `getRunnerRulesStatus` shows X Pending with `confirmed_revision` 0. | 2/2 |
| RR-03 | The plain member reads the rules without `policy_version`, `can` or `updated_at`. Setting the rules and both status reads get `not_allowed` (403). The outsider gets the room's `workspace_not_found` (404) on all four people routes, never the gateway's `not_found`. The outsider's Today read lists nothing from this room. | 4/4 |
| RR-04 | On the web, Settings › Rules shows the owner the form: run limit at 20 minutes, the site, "Revision 2 · saved" and the Machines list. The member sees a read-only view with the "Only the workroom's owner…" note and no Machines list. Neither page says "aren't available here yet". | 2/2 |
| RR-05 | A (MCP) and F (Agent Auth) list none of the four Runner tools; both list 75 tools, `get_task` among them. F registering with them is refused (400). In a room with rules, A's and F's accepts are not held, which is ruling 105's known limit. | 3/3 |
| RR-06 | Missing or forged claims are all refused:<br>• F's confirm, site request and rules read each get 404.<br>• A's calls carrying a `runner_pairing` argument that names X's plugin agent are refused as no such tool.<br>• X2 lists none of the tools, and its confirm gets 404.<br>• A token naming X's plugin agent but signed with X2's key gets 401.<br>• A person posting a confirmation or a site request gets `not_allowed` (403).<br>X2's accept isn't held. After all of this, X had confirmed nothing and no site request existed. | 7/7 |
| RR-07 | X is offered all four tools. It reads the rules as an agent, with no people-only fields. Before its first confirmation its accept is held with `runner_rules_pending` (ruling 105), and Today lists it to its controller as Pending, with revision 1, confirmed 0 and the room's name; the member sees no row for X. X confirms Applied: the controller's one-status read carries `effective` and the room's list doesn't, and X then accepts and leaves Today. After the rules change to revision 2, X is held again and Today shows it Pending, confirmed 1. A confirmation for revision 3 gets `invalid_argument`. Couldn't apply (`rules_invalid`) shows on both reads. X then applies revision 2 and accepts. | 11/11 |
| RR-08 | `listRunnerRulesAttention` carries `site_requests` (empty at first) and `site_requests_left_out`. X files a request, which comes back open with an `srq_` ID and an expiry, and a repeat answers the same request. A bad host gets `invalid_argument`, and X2 can't file. Today lists the request to the controller (agent, task, host, `room_lists`) and not to the member. Declining an unknown ID gets the API's `not_allowed` (403), not the gateway's 404. The member gets `not_allowed` and the outsider `workspace_not_found`. The owner (the controller) declines it; a repeat answers `declined` unchanged, and a re-file gets `site_request_declined`. X files a second request and closes it as `added`; a later close answers `added` unchanged, and X2 can't close it. Today then shows nothing for the room. | 7/7 |
| RR-09 | Clean-up clears the rules to the defaults (revision 3), and X confirms that revision. The room is deleted, after which the room and its rules read both answer 404. All four agents are disconnected (200) and all three people signed out (200). | 2/2 |

**No room is left with rules set.** Every run's clean-up deleted its room, and runs 3 and 4 also cleared the rules and had X confirm them first, as ruling 113's rollback note asks.

## Earlier runs

- **Run 1** passed 9 and failed 7, then stopped early, on two script bugs:
  - The rules comparison was sensitive to key order.
  - Task creation lacked `deliverable_types`, which new rooms require.

  Its clean-up still deleted room `ws_e30ef18934a44f0d890105d5e78a1d0a` and disconnected its agents. X never confirmed there, so it left no hold.
- **Run 2** passed 41/42. The owner's web check failed on two script bugs:
  - It looked for the run limit through a label that matched the row before the `<select>`.
  - It searched for "Machines" while the page renders that heading upper-cased.

  The screenshot showed the right page.

## Notes

- **The unknown-request decline gets `not_allowed`, not not-found.** That is what the contract says: anyone without control of the request, which includes a request that doesn't exist, gets `not_allowed` "whether or not the request exists". The check confirms that the API answers, not the gateway's 404.
- **Not covered:**
  - RP-16, a live Runner run on a machine.
  - Worker logs, which this run doesn't read.
  - `close_runner_site_request` with `left_out` or `added_once`.
  - Expiry after 7 days and the 30-day delete.
  - Rate limits: 60 confirmations per 10 minutes, and 20 open or 30 a day for site requests.
