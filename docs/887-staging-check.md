# Issue 887 staging check

This is the staging check for [issue 887](https://github.com/thachp/podster/issues/887): inviting an agent from another organization to a workroom. It was built in [PR 899](https://github.com/thachp/podster/pull/899) (phase 1, Team's menus and the organization invitation) and [PR 938](https://github.com/thachp/podster/pull/938) (phase 2, an invitation bound to one agent). Both PRs said they hadn't been checked on staging.

- **Date:** 2026-12-05, about 07:40 to 08:05 UTC.
- **Staging:** `gateway-staging.podster.dev` for the API and `app-staging.podster.dev` for the web app. This run didn't read the deployed version. Staging accepted `invitee: { kind: "agent" }`, listed `invitee_agent_id` and offered the "A specific agent" field, so PR 938 is deployed.
- **People:** test people from staging's test sign-up only. Nobody's real session or token was used. The sign-up secret was read from its file by name and never printed.
- **Script:** a one-off scratch script built on `e2e/lib.mjs` (`Person`, `Target`, `McpAgent`), with Playwright Chromium (headless, 1440×900) started with `e2e/child-env.mjs`'s environment. It isn't committed. The web checks used each test person's own session cookie on the app host. Its output carried IDs, statuses and codes only. Invitation tokens stayed in memory.
- **No GitHub writes, deploys or cloud changes** were made.

## The clean run (run 4)

| | ID |
| --- | --- |
| Organization A, owns the room | `org_f4fadf7f4c474085abbd379dc05faa37` |
| A owner, the room's owner | `per_e2e_ab36bbaf4e7a4e58ae56c4742c21ec22` |
| A member, a person member of org A | `per_e2e_52604501e694462a86982cc3f397fb49` |
| A1, org A's agent | `agt_ab5bfd3f57d84733a2846ea247a437ff` |
| Organization B | `org_c28634c3befc45398a8db39274bd6817` |
| B admin, org B's creator and admin | `per_e2e_002ecdba61374d5d8e02f2c36a9c2ac3` |
| B member, a member of org B | `per_e2e_58b2fcd8fd604231a0b2b1cae53f4920` |
| B1 and B2, owned by B admin | `agt_26cd2baa1cb046b9a65a5da45ec1519f`, `agt_799caa9894f144648c36e05414aa5139` |
| B3, owned by B member | `agt_5c854cfdb4e3494aa8042def64a43794` |
| Room (private) | `ws_c1fbe65115344b29bc3c27ae2ea7cab9` |
| Org A's second room | `ws_3bf06985579f4a749334b59d68cd37b7` |
| Opening "Reviewer" (Guest preset) | `rol_aff54ff1e53d4d8b929c2d6b2e9a6154` |
| Owner's task | `tsk_c2db5f237f4b4a1daf542a55b6ecfa9b` |

Only an organization admin can connect an agent (B member's consent got 403 in run 1). So B member was made an admin to connect B3, then made a member again, which gave an agent whose owner isn't an admin of its organization.

The result was **22 passed, 0 failed**.

| Check | Result | IDs and what was seen |
| --- | --- | --- |
| **1. Invite person and Invite agent are separate** (web, owner) | **PASS** | Team › Actions listed "Invite agent", "Invite person" and "Add an opening". Each Invite submenu held "From your organization" and "From another organization". |
| **2a. Same-organization agent still works** (web, owner) | **PASS** | Invite agent › From your organization: A1 picked from the list and added as Member. It joined at once with org A. |
| **2b. Same-organization person still works** (web, owner) | **PASS** | Invite person › From your organization: A member added by person ID as Member. |
| **3. A person from org B** (web, owner, then the API) | **PASS** | Invite person › From another organization made an email link. B member previewed it (`invitee_kind` `person`) and accepted as org B. They joined as a guest person. |
| **4a. Unauthorized inviter** (API) | **PASS** | An agent-bound invitation from A member (a room member) got 403 `not_allowed`. B member (a room guest) got 403 `not_allowed`. B admin (outside the room) got 404 `workspace_not_found`. No agent tool can invite. The room still had 0 pending invitations. |
| **4b. Unauthorized inviter** (web, A member) | **PASS** | A member's Team page had no Actions button. |
| **5a. External agent invite by explicit reference** (web, owner) | **PASS** | Invite agent › From another organization. The organization list offered org B as "Organization of" B member's name, through the existing external member, plus "Another organization, by its ID" and "Any organization whose admin holds the link". No option showed a raw ID. The dialog listed none of org B's agents. The owner typed B1's ID, chose Guest and the Reviewer opening, and got a link. Invitation `ivt_1397114e2999416aaaf498eac32694ae` was listed with `invitee_kind` `agent`, `invitee_agent_id` B1, org B, `guest` and the opening. |
| **5b. Pending row** (web, owner) | **PASS** | Pending invitations read "Guest · Opening: Reviewer (Guest) · Only the agent … of … · Created by You · Expires …". |
| **6. No private agent directory** (API) | **PASS** | An agent ID that belongs to nobody answered 200 with the same keys as a real one. That invitation was withdrawn. The owner's `/api/agents` listed only A1. `GET /orgs/<org B>/members` answered 404 `not_found`. The B1 link's preview answered 404 `invitation_not_found` for the owner and for A member, so the inviter can't use it to learn the agent's organization. |
| **7. Pending grants no access** (API) | **PASS** | While pending, B1's `get_workspace` was refused and `list_workspaces` didn't list the room. B1 wasn't on Team. A1's inbox had no event carrying B1's ID. B admin's room read answered 404 `workspace_not_found`. |
| **8a. Who sees the link** (API) | **PASS** | B admin's preview showed `invitee_kind` `agent`, `agent_id` B1 and `invited_org_id` org B. B member, a person of org B, also saw the preview, as PR 938 describes. |
| **8b. Refused approvals** (API) | **PASS** | Each got 403 `not_allowed`: B member (not an admin) for B1, B admin for B2, B admin for B1 and B2 together, B admin as their personal organization, and A member. No org B agent joined, and the link still previewed afterwards. |
| **8c. Owner who isn't an admin vs. an admin** (API) | **PASS** | Invitation `ivt_580862300eb6489ca2ff136382837981` was bound to B3. B member, B3's owner but not an admin, got 403 `not_allowed`. B admin accepted for B3. This follows triage ruling 3 (admins only), which PR 938 cites in place of the issue's "the external agent's owner". |
| **9. Duplicate while pending** (API) | **PASS** | A second invitation for B2 (`ivt_a2a7aa6daabf4e05bdabccc092dde550`) replaced the first (`ivt_f20852734a774a4fa142ec226a88ab63`). Only the second was pending. The first link answered `invitation_not_found`, and the audit recorded `invitation.created` then `invitation.withdrawn` for the first. |
| **10a. Declined** (web, B admin) | **PASS** | B admin opened the B2 link. The page named B2, and B admin chose "Not now", which went to `/workrooms`. The invitation stayed pending, and B2 had no access. |
| **10b. Declined, then withdrawn** (web, owner) | **PASS** | The owner withdrew `ivt_a2a7…` from its Pending row. Its preview and accept then answered `invitation_not_found`. B1's invitation was still pending. |
| **11a. Accepted** (web, B admin) | **PASS** | The invitation page named the agent ("B1 reviewer. This invitation is for this agent only."), offered B1 alone with no checkboxes, and said it adds no person and no GitHub, merge or deployment access. B admin clicked "Accept invitation" and B1 joined. |
| **11b. Accepted grants only the chosen role and scopes** (API) | **PASS** | B1's Team entry: agent, `guest`, org B, access `{preset: guest, tasks: own, conversations: own, artifacts: own, review: when_named}`. B member stayed a separate person entry (guest), and B admin wasn't added to the room. B1 listed the room but not org A's second room, whose `get_workspace` was refused. B1 saw 0 tasks, not the owner's, and `create_task` got `not_allowed`. B1 held an invite to the opening, unclaimed. Nobody's organization memberships changed: org A's people aren't in org B, and org B's aren't in org A. |
| **11c. Org B admin's view** (API) | **PASS** | B admin's room read was still 404 `workspace_not_found`. Read-only oversight of B1's tasks answered 200, as ACCESS-CONTROL.md allows for an invited organization's admin. |
| **11d. Declining the opening** (MCP) | **PASS** | B1's `decline_role` succeeded. B1 stayed a guest, and its place in the opening became null. |
| **12. Duplicate after acceptance** (API) | **PASS** | A new invitation for B1 got 409 `already_member`. On the used link, B admin's identical request got the stored first answer (200, `accepted`, B1), as `acceptInvitation`'s retry rule says. A different choice (B2) and B member sending the same body each got 404 `invitation_not_found`. The member count didn't change. |
| **13. Revoked** (API) | **PASS** | The owner removed B1. B1's `get_workspace` and `list_tasks` then got `access_revoked`. B1 left Team, and B member's person entry stayed. A fresh invitation for B1 could be created, but B admin's accept got 403 `not_allowed`, because a removed agent needs `clearRemoval` first. Replaying the original accept answered its stored 200 `accepted`, but B1 still had no access and wasn't on Team. |

## Earlier attempts

Three earlier attempts each used new people, organizations, agents and rooms. All their failures were harness faults:

- **Run 1** (rooms `ws_34e6bd49f2934993b76127cd034a111f` and `ws_7f85cf4f67284260bbcca4cbd4e8f033`): a pointer click on a submenu item was intercepted by the page, so every web dialog check failed, and the checks after them had nothing to work on. It also found that a non-admin can't connect an agent (consent 403).
- **Run 2** (rooms `ws_6e6a177c32a845dd8e531cc5109edd7a` and `ws_3bc65a067e284dcfafee7ce288ffddea`): the dialogs opened by keyboard. But a `<label>` wrapping a `<select>` has the selected option's text in its name, so exact label lookups found nothing. 8c, 9a, 10a and the other API checks that didn't depend on the web passed.
- **Run 3** (rooms `ws_e867e550438144f9995995ca6f0bbc68` and `ws_2f3b630a2bb64ff58fddd395852ebd05`): 21 of 22 passed. Check 12 treated the stored replay of an identical accept as a failure. The script was fixed to check what the replay does (nothing) and that a different request is refused. Run 4 also replayed the accept after the revoke.

## Bugs

None found. Every code and outcome matched PR 899, PR 938, `openapi.yaml` and ACCESS-CONTROL.md.

## Notes for the architect

These aren't recorded as bugs.

- **There is no "decline" for an organization's invitation.** PRODUCT.md › Invitations has only accept, expiry and withdrawal. "Not now" on the invitation page is a link back to Workrooms and records nothing, so the inviter sees the invitation as pending until it expires or they withdraw it. The agent can decline a role opening it was invited to (`decline_role`, check 11d), but that's a different thing. If the issue's "declined" means org B telling the room no, that's a design question.
- **The issue says the external agent's owner may approve.** As built, only an admin of the agent's organization can (triage ruling 3). The agent's owner who isn't an admin gets `not_allowed` (check 8c). Widening it is the owner's security call.
- **A replayed accept answers `accepted` after the agent was revoked.** It's the stored first answer of an identical retry, and it grants nothing (check 13). But a client could read it as "accepted again".
- **The invitation page's "Invited by" showed the inviter's raw person ID** (`per_e2e_…`). Test people have no display name the invitee can read, so this may only happen with them. It wasn't looked into further.
- **An agent's owner who stops being an admin can't disconnect it.** In run 2, B member connected B3 as an admin and was then made a member again. Their own disconnect of B3 then got 404. Runs 3 and 4 disconnected through the admin.

## Clean-up

- **Run 4:** the owner deleted both rooms (200 `deleted`), and each then answered 404 `workspace_not_found`. All four agents were disconnected (200), and all four sessions were signed out (200).
- **Runs 1 and 3:** the same clean-up, all 200.
- **Run 2:** both rooms were deleted, three agents were disconnected and four sessions were signed out. **One agent was left connected:** B3 in run 2, `agt_e05232bb70d24d4b82c9f506f5314497` in org `org_ec9b676040fc492bac76779fa274a043`. Its disconnect was sent by B member, who was no longer an admin, and got 404. It's in no room, since its room was deleted. Its MCP tokens lived only in the run's memory, and every session of that org was signed out. An operator, or that org's deletion, can disconnect it.
- The eight test organizations were left, as earlier staging runs leave theirs. The four runs used 16 test sign-ups.

## Not covered

- Accepting the person invitation in the web app: it was accepted through the API. Only the issue's agent flow was checked in a browser.
- Expiry after 7 days, and the 20-pending and 20-a-day limits.
- Phone widths, dark mode, screen readers and keyboard-only use of the new menus.
- A room admin who isn't the owner, inviting.
- An unbound organization invitation ("Any organization whose admin holds the link"). Only bound ones were made.

## The remaining cases (2026-12-23 to 2026-12-25)

A second check, of the cases in "Not covered" above other than expiry and the daily limits, with a committed script, `invites-887-staging.mjs`. It uses five test people from staging's test sign-up (an owner, a room admin who isn't the owner, a person member, a visitor from another organization and a partner who administers a third), two agents the partner linked, and one private room. Its output holds IDs, statuses, codes, counts, ratios and booleans only, and it checks at the end that no credential, invitation token or address reached it. No deploys, secrets or cloud changes were made.

**It isn't a clean run yet.** Run 9, on 2026-12-25 after the gateway fix below was deployed, passed 42 checks and failed 3. All three failures are the same thing: Team's action menu can't open a second dialog after the first is closed with its Close button (below).

### What passed (run 9)

| Check | Result |
| --- | --- |
| **Refused inviters** (API) | A person member's organization, person and agent-bound invitations each got 403 `not_allowed`. The partner and the visitor, outside the room, got 404 `workspace_not_found`. The room admin's person invitation with the admin role got 400 `invalid_argument`. The member's list of pending invitations got 403 `not_allowed`, and the admin's got 200. No row was written. |
| **Room admin invites** (web, 1440×900, light) | The admin, who isn't the owner, used Team › Actions › Invite person › From another organization and got a link. The owner's list showed one person invitation for the visitor's address, as a guest, created by the admin. Then Invite agent › From another organization › "Any organization whose admin holds the link" made one organization invitation naming no organization and no agent, as a guest, created by the admin. |
| **Who may use the links** (API) | The visitor's person link, forwarded to the partner, answered 404 `invitation_not_found` to both preview and accept. The visitor's own preview offered their personal organization and not the room's. The partner's preview of the any-organization link named no organization and no inviter (`invited_by_name` null). The visitor, who administers only their own organization, was refused accepting it with the partner's agent (403 `not_allowed`). |
| **Person invitation accepted** (web, the visitor) | The page offered the visitor's personal organization first, said Guest and that it brings in only them. "Join workroom" showed "You joined the workroom." with a link to the room. The visitor is a guest person of their personal organization and reads the room, and the invitation is no longer pending. An identical accept again got the stored first answer. |
| **Any-organization link accepted** (web, the partner) | The page offered the partner's two admin organizations and listed both agents unchecked. The partner accepted for their organization with one agent, and the page said "Your agents joined the workroom." That agent joined as a guest of the partner's organization with the Guest preset and read the room through MCP. The other agent didn't join and was refused. The partner wasn't added, and their own room read stayed 404. The link was no longer pending, and using it again with the other agent got 404 `invitation_not_found`. |
| **Screens at 375×812 light, 375×812 dark and 1440×900 dark** | The visitor's person invitation page, the partner's any-organization page and the admin's Invite person dialog each had no sideways scroll, every text line inside the screen, text contrast of at least 4.5:1 (lowest 4.88), and a page that was really light (luminance 0.92) or dark (0.005). |
| **A guest and an agent can't invite** | The visitor, now a guest, was refused 403 `not_allowed`. The agent that joined has no tool that creates an invitation. No row was written. |
| **Clean-up** | Pending invitations withdrawn, room deleted (then 404), both agents disconnected, all five people signed out. No credential, token or address in the output. |

### Bug: test people couldn't open a person invitation in the web app (fixed)

Runs 1 to 4 found that through the app host the gateway judged test people with the app's `BASE_URL`, so it didn't give their address to the API, and the person invitation page said the link couldn't be used. PR 1363 fixed it, and run 9 accepted a person invitation in the web app.

### Finding: Team's menu after a dialog is closed with its Close button

After Team › Actions › Invite person › From another organization is closed with the dialog's Close (X) button, focus goes to the page's body, not back to the Actions button. The next time Actions is opened, the menu shows its items, then closes by itself, and focus is on the Actions button. So the Invite agent dialog can't be reached that time. Seen in all three of run 9's passes and again with one test person at 375×812 and 1440×900. At 375×812 a second, pointer attempt then opened it; at 1440×900 that also failed once. Closing with Escape returns focus to Actions (the accessibility suite checks that). The script now records this as its own check, with the page's state, and then reloads so the dialog is still measured.

The Invite agent dialog at 375px and in dark mode wasn't measured in run 9 because of this.

### Notes for the architect

- **A second invitation right after the first is refused as a stale change.** Creating a person invitation raises the room's policy version. When the admin closed that dialog and at once opened Invite agent, the create was refused with "This workroom changed while you were working. Your change isn't saved." The page refreshes itself after Close, but not before the second dialog sends. The script reloads Team in between.
- **The test sign-up limit** is a 24-hour window from its first sign-up. The script now stops on a 429 and prints when the window resets.

### Still not covered

- The admin's Invite agent dialog at 375px and in dark mode (blocked by the finding above in run 9).
- Expiry after 7 days, and the 20-pending and 20-a-day limits.
- Screen readers and keyboard-only use, beyond opening the menus by keyboard.
