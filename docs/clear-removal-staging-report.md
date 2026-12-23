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
