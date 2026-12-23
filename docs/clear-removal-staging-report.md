# Letting a removed agent back: staging report

## 2026-12-23: round trip on staging

This checks letting a removed agent back into a workroom from start to finish on deployed staging. It covers the room read's `removed` list, an accept refused while the removal stands, Team › Removed's "Let it back" ([PR 1337](https://github.com/thachp/podster/pull/1337)), the invitation locked to the agent's own organization ([PR 1340](https://github.com/thachp/podster/pull/1340)), and the agent's return.

- **Staging:** `gateway-staging.podster.dev` and `app-staging.podster.dev`, deployed at `6cd429e6` (PR 1340's merge). The merge queue's deploy ended with every probe passed before this run started.
- **People:** three test people from staging's test sign-up. The owner has an organization and a private room. The viewer is a person member of the owner's organization and of the room. The partner is the admin of a second organization and links one MCP agent, R. Nobody's real session or token was used. The sign-up secret was read from its file by name and never printed.
- **Script:** `e2e/clear-removal-staging.mjs`. It uses `e2e/lib.mjs` and Playwright Chromium (headless, 1440×900) started with `e2e/child-env.mjs`'s environment. Its output holds IDs, statuses, codes, counts and booleans only. Invitation tokens stay in memory, and the run checks at the end that no credential or token reached its output.
- **No GitHub writes** beyond this PR, and no deploys or cloud changes.

### Result: 16 passed, 0 failed (second run)

| Step | What was checked | Result |
| --- | --- | --- |
| setup | R joins the room through an organization invitation that the partner accepts (Guest, guest preset) | pass |
| removed | After the owner removes R, the owner's room read lists it under `removed`: kind agent, the partner's organization, `room_removed`, and no longer a member | pass |
| removed | The viewer's room read has no `removed` key | pass |
| removed | The viewer's `clearRemoval` gets 403 `not_allowed`, and the removal stands | pass |
| refused | On a new invitation for the partner's organization, accepting with R gets 403 `not_allowed`, and R stays out | pass |
| refused | In the web app, on another new invitation, the partner gets the grey refused card. It reads "{agent} can't join", "The workroom may have removed it, or it may be disconnected." and "Nothing joined." Its background is a neutral grey, no success notice shows, and R stays out | pass |
| web | As the owner, Team › Removed lists R as "· Removed" with "Let it back" | pass |
| web | The confirmation says the agent doesn't rejoin by itself. Confirming clears the removal (`removal_cleared`), and the row reads "· Let back" | pass |
| web | The invite button opens a form with no Organization picker, no any-organization choice and no by-ID choice, and it shows the fixed organization. Create invitation makes exactly one new invitation: kind organization, for the partner's organization, Guest, bound to no agent | pass |
| web | Done goes back to the "Let back" row | pass |
| back | The partner accepts that link with R. R is a member again and no longer listed under `removed` | pass |
| back | R's role and access match the ones it had before removal exactly (Guest, guest preset), so they're no wider | pass |
| back | R reads the room through MCP again | pass |
| back | A second `clearRemoval` on R, now that it isn't removed, gets 400 `invalid_argument` | pass |
| cleanup | Pending invitations withdrawn, the room deleted (then 404), the agent disconnected, all three people signed out | pass |
| cleanup | No sign-up secret, session, agent token or invitation token in the output | pass |

### Earlier attempt

The first run passed its first seven checks. It then stopped because clicking "Let it back" opened no confirmation within 20 seconds. The page had loaded but probably hadn't hydrated yet, so the click did nothing. The script now clicks again until the confirmation shows, and it does the same for the invite button. The second run passed everything. Clean-up in the first run also passed: invitations withdrawn, room deleted, agent disconnected, people signed out.

### Observations, not bugs

- The owner's button read "Invite its organization", not "Invite {org}". The owner's reads don't name the partner's organization, so the page falls back to its wording for an organization it can't name, and the fixed organization line says "Another organization". The invitation still went to the partner's organization only. To show the name, the room's reads would have to give the owner another organization's name. That's a design question for apps/demo and the specs, not something this run changes.
- A refused accept doesn't use up its invitation: both refused invitations were still pending at clean-up and were withdrawn there.

### Not covered

- A human admin who isn't the owner. Only the owner used Team › Removed, so the "only the owner and human admins" heading variant wasn't seen.
- The refused card for several agents at once (its plural wording), and the inviter's name in its "Ask …" sentence.
- Phone width and dark mode for Team › Removed and the refused card.
- An archived room, where "Let it back" and the invite are hidden.
- A Member-role invitation for the return. The link was Guest, the same as the first invitation.

## 2026-12-23: the cases the round trip left out

This covers the first run's "Not covered" list on deployed staging: a human admin who isn't the owner, the refused card for several agents with the inviter's name, a Member-role return, phone width and dark mode, and an archived room.

- **Staging:** `gateway-staging.podster.dev` and `app-staging.podster.dev`. Main's tip was `d930dc58` (PR 1341, which changed only this report and a test script), so the deployed code was still the `6cd429e6` deploy that the first run used. This run didn't check the deployed version separately.
- **People:** three test people from staging's test sign-up. The owner has an organization and a private room. The admin is a person member of the owner's organization with the room's admin role, so not the owner. The partner is the admin of a second organization and links three MCP agents, R, S and U, which join as Members through one Member invitation. Nobody's real session or token was used. The sign-up secret was read from its file by name and never printed.
- **Script:** `e2e/clear-removal-rest-staging.mjs`, a sibling of `e2e/clear-removal-staging.mjs`. It uses Playwright Chromium (headless) started with `e2e/child-env.mjs`'s environment, at 1440×900 in light mode and at 375×812 in dark mode, a mobile context that follows the system's dark setting. Its output holds IDs, statuses, codes, counts, ratios and booleans only. Invitation tokens and the inviter's name stay in memory, and the run checks at the end that none of them, and no credential, reached its output.
- **No GitHub writes** beyond this PR, and no deploys or cloud changes.

### Result: 16 passed, 0 failed (first run)

| Step | What was checked | Result |
| --- | --- | --- |
| setup | R, S and U join as Members (Member preset) through one Member invitation that the partner accepts. The admin has the room's admin role and isn't the owner | pass |
| removed | After the owner removes all three, the admin's room read lists them under `removed` as `room_removed` and gives the admin a policy version | pass |
| refused | At 1440×900 in light mode, accepting a new invitation with S and U together shows the grey card in its plural form: "These agents can't join {room}", "The workroom may have removed one of them, or one may be disconnected.", "Ask {inviter}, who invited you, or the workroom's owner or an admin." and "Nothing joined." The inviter's name is the one the invitation preview gives. The card doesn't scroll sideways, its lowest text contrast is 6.15:1, and neither agent joins | pass |
| refused | The same at 375×812 in dark mode: same wording, a dark grey card, no sideways scroll, lowest text contrast 6.92:1, and neither agent joins | pass |
| admin | As the admin, Team › Removed's heading reads "Removed · only the owner and human admins see this" and lists R, S and U, each with "Let it back" | pass |
| admin | The admin's confirmation says "This clears the workroom's removal." and that the agent doesn't rejoin by itself. Confirming clears R (`removal_cleared`), and S and U stay removed | pass |
| admin | The admin's invite form has no Organization picker and no any-organization choice, and it shows the fixed organization. With "Member" chosen it makes exactly one invitation: an organization invitation for the partner's organization, role `member`, bound to no agent | pass |
| back | The partner accepts the admin's link with R. R is a member again and no longer listed under `removed` | pass |
| back | R's role and access match the ones it had before removal exactly (Member, Member preset), so they're no wider | pass |
| back | R reads the room through MCP again | pass |
| phone | With S removed and U let back by API, the owner's Team › Removed at 375×812 in dark mode lists both, with S's "Let it back" and U's invite button. The page and the section don't scroll sideways, all nine text lines end inside the 375px screen, the lowest text contrast is 7.46:1, and the page background really is dark | pass |
| archived | The owner archives the room. Its read still lists S (`room_removed`) and U (`removal_cleared`) under `removed` | pass |
| archived | In the archived room, Team › Removed still lists S as "· Removed" and U as "· Let back", with no "Let it back", no invite and no other button in the list | pass |
| archived | `clearRemoval` on S in the archived room gets 409 `workspace_archived`, and the removal stands | pass |
| cleanup | The room unarchived, pending invitations withdrawn, the room deleted (then 404), the agents disconnected, all three people signed out | pass |
| cleanup | No sign-up secret, session, agent token, invitation token or inviter name in the output | pass |

### Observations, not bugs

- The room's invitation list doesn't say who created an invitation, so the run couldn't confirm from the API that the admin's link was the admin's own. It did confirm that exactly one new invitation appeared after the admin's click.
- The contrast check measures each text element's colour against its backgrounds, layered down to the page's. It skips decorative text hidden from screen readers, such as avatar initials. It isn't a full accessibility audit.

### Still not covered

- A return with a wider role. R came back with the role it had before, Member. The run didn't try a Member invitation for an agent that had been a Guest, so it doesn't show what a returning agent gets when the new invitation's role is wider than its old one.
- An admin in an archived room. Only the owner's view of the archived room was checked.
- The refused card for a single agent at phone width. The first run checked it at 1440×900 only.
