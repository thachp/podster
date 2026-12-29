# Team › Organizations and Revoke organization: staging check

This is the first staging check of PR 1436, the web's Team › Organizations with **Revoke organization**. The button calls `DELETE /api/v1/workspaces/{ws}/organizations/{org}` (`revokeOrganization`).

The result is **10 passed, 0 failed, 1 skipped**. That's run 2's checks with OR-02c taken from run 3. The PR shows no failures.

- Run 2 had 9 passed, 1 failed and 1 skipped. The failure, OR-02c, was in the harness. After the re-read, the revoked organization's row changes its name from "Organization of {person}" to "Another organization 1", and the check looked for the old name. The row did say "No one from Another organization 1 is here now." with no "Invited", which the screenshot shows. See [The row's name changes on the re-read](#the-rows-name-changes-on-the-re-read).
- Run 3 (`--revoke-only`) reran OR-01, OR-02 and OR-06, judging OR-02c by the row's current name. OR-02c passed. OR-02d hit a harness error in that mode (it read the plain member's ID, but that mode has no plain member), so OR-02d's result is run 2's pass. The script now handles this mode.

## Runs, 2026-12-29 about 18:25–18:35 UTC

- **Staging:** `gateway-staging.podster.dev` and `app-staging.podster.dev`. The brief says it's deployed at `ddb88b54`, the merge of PR 1436. This run didn't read the deployed version itself.
- **Driven by:** [`e2e/revoke-organization-staging.mjs`](../e2e/revoke-organization-staging.mjs). Setup goes through the public gateway with `e2e/lib.mjs`'s `Person` and `McpAgent`. Every case is driven in the web app with Playwright Chromium, launched with `{ env: childEnv() }`, and then checked against the room read. No Runner.
- **People:**
  - A made organization OA and rooms R1 and R2.
  - M joined OA and is a person member of R1.
  - H joined OA and is a human admin of R1.
  - P belongs to another organization: OB, P's personal organization. P joined R1 and R2 through person invitations. OB's agent GB, connected over hosted MCP, joined R1 through an organization invitation that P accepted.
  - R2 was archived after P joined.
- **Sign-ups:** 10 takes of staging's test sign-up, with no 429. Runs 1 and 2 took four each and run 3 took two.
- **Run 1** had 4 passed, 4 failed and 1 skipped. Every failure was the harness reading the avatar's initials as the organization's name, so the confirm button it looked for didn't exist. The screenshot showed the demo's confirm, correctly worded. Fixed before run 2.
- **Clean-up:** every run deleted its rooms (each read 404 afterwards), disconnected GB and signed everyone out. The output had no secrets, cookies or addresses (the script checks this), and there were no clean-up failures.

| | Run 2 ID | Run 3 ID |
| --- | --- | --- |
| Organization OA | `org_ab896f14387f48dabf736d6047c68ade` | `org_ddbf199b9c3344a091c12a1d15ba1ef7` |
| Organization OB | `org_7d61e8ab18ce4da9839a2f6621037ea7` | `org_100e16063d1b4c0bb6767860121ede6d` |
| Room R1 (deleted) | `ws_ee9bfc16d73a49b2aacea23b85a4328b` | `ws_f12375888dd74c529fbab94eec123bc3` |
| Room R2, archived (deleted) | `ws_5909bf12b26246bfa7c11c837833313c` | none |
| Agent GB (disconnected) | `agt_f444828b73314b3bbf88a53779298852` | `agt_f346470039434cdba4609232a4fc0b09` |

## Results

| ID | Check | Result |
| --- | --- | --- |
| setup | R1 holds M (member), H (admin), P and GB. R2 is archived with P in it | pass |
| OR-01 | The owner's heading reads "Organizations · only you and human admins see this". OA's row says "· Owns this workroom" and "This workroom belongs to it, so it can't be revoked.", with no control. OB's row says "· Invited" and "… are here.", and has an enabled **Revoke organization**. There are exactly two rows | pass |
| OR-02a | The confirm is titled "Revoke {org}?" and carries the demo's four sentences: who leaves R1 now, Let it back, invitations stop working, oversight. It names GB, and its button is "Revoke {org}" | pass |
| OR-02b | After confirming, the notice reads "{org} revoked. {P} and {GB} left.", from the API's `revoked` list | pass |
| OR-02c | After the re-read, GB shows under Removed. OB's row no longer says Invited and reads "No one from {its current name} is here now." (run 3) | pass |
| OR-02d | The room read agrees: P and GB are gone, M and H stay, and OB's two leavers are in `removed` | pass |
| OR-03 | M, a plain member, sees no Organizations section, no heading and no Revoke organization button | pass |
| OR-04 | In archived R2, OB's button is enabled. Neither the section nor the confirm mentions unarchiving. The revoke succeeds and names who left, P is gone, and the room stays archived (ruling 2026-12-29) | pass |
| OR-05a | H, a human admin, reads "Organizations · only the owner and human admins see this". OA's row has no control, and OB, which has no admin here, offers the button | pass |
| OR-05b | Owner-only: a human admin gets no button where the organization has an admin here | skipped |
| OR-06 | A second revoke of OB in R1: the confirm says "No one from {org} is in {room} now.", the notice reads "{org} revoked." and names no one, no refusal shows, and the room's members are unchanged | pass |

## Notes

### The row's name changes on the re-read

Before the revoke, the owner's page names OB "Organization of {P's name}", because that name comes from OB's people still in the room. After the revoke no one from OB is here, so the re-read names it "Another organization 1". The notice, which was written before the re-read, still uses the old name. The Removed row for GB says "An agent from Another organization."

This follows the PR's own naming rule (gap 3), so it isn't a failure. But within one screen the same organization appears under two names, which may confuse people. Raising it as a design question.

### OR-05b isn't reachable on staging

The API asks for `AppointAdmin` only when another organization has an admin in the room. The handler notes that only an older room could hold one. Today a person invitation is never for the admin role (it answers `invalid_argument`), and another organization's person can't be given admin. So no current room can set this case up, and the run records it as skipped. The unit tests in `revoke-organizations.test.tsx` still cover the web side of it.

### The PR's gap 1, seen live

After a revoke, OB's row still offers **Revoke organization**, because the room read has no "Revoked" state. OR-06 shows that pressing it again is harmless: it succeeds, names no one and removes no one.

## Not covered

- The refusals' wording: `not_allowed` for an admin's stale click, and `invalid_argument` for the room's own organization. The UI never offers either of these, so a real click can't produce them.
- Pending invitations to OB being withdrawn by the revoke. No pending invitation was left at the time of the revoke.
- Mobile widths and accessibility. CI's a11y job covers the page with fixtures, not this flow.
