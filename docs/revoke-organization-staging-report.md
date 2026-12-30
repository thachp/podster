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

## PR 1442: `org_revocations` and the Revoked row (`--revoked-state`)

This is the first staging check of PR 1442, deployed at `1e8f1328` according to the brief. The PR adds `org_revocations` to the managers' room read and a "Revoked" state to the web's Team › Organizations. This run didn't read the deployed version itself.

The result is **11 passed, 1 failed, 0 skipped**, from one run at about 21:31 UTC on 2026-12-29. The failure, RS-02b, was in the harness, not the PR. The screenshot shows both the notice and the row reading "Another organization 1", which is what RS-02b checks for. See [RS-02b](#rs-02b-a-harness-failure).

- **Driven by:** `node revoke-organization-staging.mjs --revoked-state`. Setup used the public gateway. The rows and both revokes were driven in the web app with Playwright Chromium (`{ env: childEnv() }`), then checked against the room read and the audit log.
- **People:** three test sign-ups, with no 429.
  - A made organization OA and room R1.
  - M is a plain member of OA and R1.
  - A's agent GA (hosted MCP) is a member of R1.
  - P, from P's personal organization OB, joined R1 through a person invitation.
- **Clean-up:** the room was deleted (it then read 404), GA was disconnected and all three people signed out. There were no clean-up failures and no secrets in the output.

| | ID |
| --- | --- |
| Organization OA | `org_d0ccd8d7a9e7499d83754b91300f8a51` |
| Organization OB | `org_2ae336972c7b4b7db14ee0d58b81f706` |
| Room R1 (deleted) | `ws_ac04018378424b949edc230d8374d938` |
| Agent GA (disconnected) | `agt_130ae9b4d9ab4c55bfdf2f2f2dec1a3a` |

| ID | Check | Result |
| --- | --- | --- |
| setup | R1 holds M, GA and P | pass |
| RS-00 | Before any revoke, the owner's read has `org_revocations` as an empty list | pass |
| RS-01a | After the revoke, the owner's read has exactly one entry for OB, with keys `org_id, revoked_at` and a numeric time | pass |
| RS-01b | M's room read and GA's `get_workspace` have no `org_revocations` key | pass |
| RS-02a | OB's row says "· Revoked" and "Revoked · {time}. Its agents are under Removed: …", with no button and no "Invited" | pass |
| RS-02b | The notice and the row use the same label, a neutral "Another organization n". Before the revoke the row's label was "Organization of {P}" | **fail (harness)** |
| RS-02c | A fresh load still shows the row as Revoked, with a neutral label and no button | pass |
| RS-03 | After an unaccepted organization invitation to OB, made after the revoke, the row says "Revoked · … · Invited again" and keeps an enabled Revoke organization | pass |
| RS-04a | A second revoke, done in the web, moves `revoked_at` forward, and there is still one entry | pass |
| RS-04b | That invitation is no longer in the pending list, and the audit log has exactly one `invitation.withdrawn` for it | pass |
| RS-04c | The second notice names no one, and the row goes back to Revoked with no button and no "Invited again" | pass |
| RS-05 | After P is let back by accepting a new person invitation, the row says "· Invited" and "… is here.", has the button and doesn't say Revoked. The read still lists OB's revocation, as the PR says it should | pass |

### RS-02b, a harness failure

The harness read the notice's label from the first element `getByText(/ revoked\./)` matched, and that element wasn't the notice. It recorded different labels and a notice that named no one who left. The screenshot taken at that moment shows the notice reading "Another organization 1 revoked. {P} left." above OB's row, which is labelled "Another organization 1". No "Organization of …" label is on the page.

So the behaviour RS-02b checks for was there, but it's judged from the screenshot, not by a passing run. The script now reads the label from the row once the page settles. It looks for "{row label} revoked." in the page text, and checks that no "Organization of" label shows anywhere. That fix hasn't run yet: a rerun needs three more sign-ups, and the brief allowed four.

### Not covered

- An organization known only from its revocation (nobody from it ever in the read's `removed`) being listed. Every run's OB had a leaver.
- An admin's view of the Revoked row.
- The rule that a truncated or unread invitation list keeps the button on every revoked row.
