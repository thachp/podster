# Issue 1046 Runner rules staging check

This is the staging check for [issue 1046](https://github.com/thachp/podster/issues/1046), Runner room rules and site requests, after PR 1252 switched the gateway's `RUNNER_ROOM_RULES` and `RUNNER_SITE_REQUESTS` on for staging ([ruling 113](spec/RULINGS.md#ruling-113)). Staging was deployed at `ea3f0151`. It checks what a deployment can show without a live Runner. RP-16, the live Runner run, is the owner's machine's and isn't covered here.

- **Date:** 2026-12-15, about 02:40 to 03:00 UTC for runs 1 to 4, and about 04:35 to 04:42 UTC for run 5, which added RR-10. Run 5's staging was the same deployment as far as this check knows (at or after `ea3f0151`); the script doesn't read the deployed version.
- **Staging:** `gateway-staging.podster.dev` for the API and agents, and `app-staging.podster.dev` for the web.
- **Script:** [`e2e/runner-rules-1046-staging.mjs`](../e2e/runner-rules-1046-staging.mjs), run from `e2e` with `PODSTER_E2E_SIGNUP_SECRET` set. It never prints the secret. It signs up three test people and cleans up after itself. The output carries only IDs, statuses, codes, counts and booleans. The test hosts are fixed values: two named ones, and for RR-10 a numbered series under one made-up domain. None is printed or contacted. The web checks use Playwright Chromium with `e2e/child-env.mjs`'s environment.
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

**Run 5, with RR-10, was clean: 49 passed, 0 failed**, exit 0. Its IDs were room `ws_3c553d204a604b4e970bd779afe8466a`, A `agt_a323409e03dd4055a65a756ff7265d95`, F `agt_0805705db484badc093ab510f90114f4`, X `agt_41ed934600084074989ede1884104944` and X2 `agt_28f3e3039fcc4f04bb001a5595534125`. RR-01 to RR-09 gave the same results as run 4, so the table below covers both. For RR-10, X's pairing also holds `release_task`.

Run 4, of the script before RR-10, was clean: **42 passed, 0 failed**, exit 0. Its IDs were room `ws_5e7eb6229b6b43e490be301656deacf0`, A `agt_4717b0ec32d3489a9f6317901309fd97`, F `agt_60f4b64737c4b3d5a29d1bb4bb317015`, X `agt_776bddebda094f34909553882c03e4e7` and X2 `agt_949501230db5462cb0f6f698a0dac38f`. Run 3 (room `ws_42e20b045205452a8e59c0882d946559`) gave the same 42/0, before two CI fixes: renaming the pairing helper's shadowing names, and comparing the shown site as a whole line rather than a substring.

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
| RR-10 | Runner's other closes, release, Today's cap and the server's limits:<br>• X closes a request as `left_out`. It leaves Today, and re-filing the same host gets `site_request_declined`.<br>• X closes one request as `added_once`. It withdraws another that Today still listed as open, and neither stays on Today.<br>• X accepts a new task and files a request for it. Once X releases that task, Today's read leaves the request out at once.<br>• With 5 open, the attention read lists all 5 for the room and `site_requests_left_out` is 0. The owner's Today on the web shows 3 site cards, the 3 oldest, then "And 2 more sites … tried to reach in …".<br>• Filing until refused: 15 more succeed, and the 21st open request gets `rate_limited` with 20 open and 26 made that day.<br>• After X closes 10 as `withdrawn`, its 27th to 30th requests of the day succeed and the 31st gets `rate_limited`, with 14 open. | 7/7 |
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

- **A `rate_limited` refusal reaches a Runner pairing as HTTP 500.** The API answers 429 `rate_limited`, but Agent Auth's execute path in the gateway (`apps/gateway/src/index.ts`, `onExecute`) maps the API's status through `ERROR_NAMES`, which has no 429. So the agent gets 500 `INTERNAL_SERVER_ERROR`, with `rate_limited` still in the body's code. Both RR-10 limit checks saw this. They pass on the code, which is what the spec names. Runner's `retry.ts` retries on 429 and on 500 alike, so Runner's behaviour is the same either way. But a client that reads the status sees a server fault where it should see a limit, and the API's `Retry-After` is lost. This is a gateway fix for another PR: adding 429 to `ERROR_NAMES`. This check doesn't make it.
- **Today's cap of 3 is the web's, not the read's.** RUNNER-POLICY.md 12.5's "at most 3 site cards per agent per room, then 'and N more'" is `SITE_CARDS_PER_AGENT` in `apps/web/app/(shell)/attention/runner-rules-today.ts`. The API's `listRunnerRulesAttention` lists up to `ATTENTION_PER_ROOM` (50) open requests a room, and only those past 50 count in `site_requests_left_out`. One agent can have at most 20 open, so on staging `site_requests_left_out` stays 0 with one agent. RR-10 checks both halves: all 5 in the read, and 3 cards plus "And 2 more" on the web.
- **The unknown-request decline gets `not_allowed`, not not-found.** That is what the contract says: anyone without control of the request, which includes a request that doesn't exist, gets `not_allowed` "whether or not the request exists". The check confirms that the API answers, not the gateway's 404.
- **Not covered:**
  - RP-16, a live Runner run on a machine.
  - Worker logs, which this run doesn't read.
  - Expiry after 7 days and the 30-day delete. These are covered by `apps/api/test/runner-site-requests.spec.ts`, "expiry and deletion" ("an open request ends at 7 days or when its task leaves the agent; a closed one goes 30 days on"), and by core's `expired` and `delete_due` in `crates/core/src/site_requests.rs`.
  - The limit of 60 confirmations per agent per room in 10 minutes. This is covered by `apps/api/test/runner-rules.spec.ts`, "are taken in an archived room (decision 11), and count at most 60 per agent per room in 10 minutes, in memory".
  - `site_requests_left_out` above zero, which needs more than 50 open in one room and so several agents. This is covered by `apps/api/test/runner-site-requests.spec.ts`, "Today's attention read, over the room's cap".
  - The 30-day suppression ending. Staging only shows that it starts.
