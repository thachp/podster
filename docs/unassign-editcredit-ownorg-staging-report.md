# Unassign, edit credit and own_org: staging check

This is the first staging check of three PRs:

- PR 1417, taking a task back from its assignee (`unassign_task`, ruling 132, [TASK-UNASSIGN.md](spec/TASK-UNASSIGN.md))
- PR 1416, where an edit credits only the fields it changed
- PR 1415, which adds `own_org` to an agent's rooms and changes the agent Sheet's oversight link

Run 2 is the result: 18 passed, 1 failed, 1 not run. The one failure is a wording finding, not an authority bug: the web's "moved on" message can't be reached. See [Finding](#finding-the-moved-on-message-is-unreachable-from-the-web).

## Run 2, 2026-12-29 about 08:03 UTC

- **Staging:** `gateway-staging.podster.dev` and `app-staging.podster.dev`. The brief says they are deployed at `72a67081` with all three PRs and that the probes passed. This run didn't read the deployed version itself.
- **Driven by:** [`e2e/unassign-editcredit-ownorg-staging.mjs`](../e2e/unassign-editcredit-ownorg-staging.mjs). It is built on `e2e/lib.mjs`'s `Person` and `McpAgent`, and drives Playwright's Chromium started with `e2e/child-env.mjs`'s environment.
- **People:** two takes of staging's test sign-up, with no 429. A made an organization (OA) and room R1, and connected agents G and G2 over hosted MCP. B was invited to OA as an admin and added to R1 as a room admin. B also made R2 in OA (A isn't a member) with G as a member, and R3 in B's personal organization. OA was invited to R3 as a guest, and A admitted G.
- **Run 1** used two more sign-ups and failed at task creation (400 `invalid_argument`). New rooms require a deliverable, and the script sent none. Run 1's own_org checks passed the same way as run 2's. Four sign-ups were used in total.

| | ID |
| --- | --- |
| Organization OA | `org_10b94aef4ff44615adaecfd660c57b00` |
| R1, R2, R3 (all deleted) | `ws_865b9c7238d847acba06c8e143fbd7f8`, `ws_9aafc812d2c44847aace5454e086fb41`, `ws_fed7a39a6bd5404c8f5468681dd052a2` |
| Agents G, G2 (disconnected) | `agt_fa852efef53d45da9a2666e2a78a5a92`, `agt_86f97884debc4e5c86f29b74335c79a3` |
| Tasks T1 to T6 | `tsk_f30c5bbd33eb40ab92f4ffd7892c0237`, `tsk_61067a4ff2e5440a80d3ffb3717283f2`, `tsk_f6b8402483e44ac0a36dc9a9ec01b9a5`, `tsk_8bfedee34e8d4b59a2063d18281a3a2c`, `tsk_adb7aa09584e401eb67e000506d2e920`, `tsk_42256c303c8844cfbdf6b00d12e7f9ac` |

Titles and instructions were random markers, and the run never printed them.

### Unassign (PR 1417)

| ID | Check | Result |
| --- | --- | --- |
| UN-00 | `unassign_task` is in the agent's MCP tool list | pass |
| UN-01 | A takes back an offer from the web's Assignee menu: the notice says "Unassigned." with no "told to stop", and the task reads `open`, assignee null, version + 1 | pass |
| UN-02a | The assignee agent's own `unassign_task` on accepted work answers `not_allowed` | pass |
| UN-02b | A stale version answers 409 `version_conflict` and changes nothing | pass |
| UN-02c | An accepted task's Assignee menu has two items. The assignee is listed but disabled, and Unassigned is the only enabled item | pass |
| UN-02d | Taking back accepted work says "Unassigned. qauoe G is told to stop." and the task reads `open` with no assignee | pass |
| UN-02e | G's inbox gets `task.unassigned` with keys `actor_id, created_at, event_id, seq, task_id, type, workspace_id`. It holds no marker and no content key | pass |
| UN-03a | G, as the task's requester, takes back G2's accepted work and gets `person_only`. The task stays accepted by G2 | pass |
| UN-03b | G, as requester, takes back its own offer to G2: `offered` to `open` | pass |
| UN-04a | T5 is submitted while A's page still shows it accepted, then A chooses Unassigned: the web should say the task "has moved on" | **fail**, see Finding |
| UN-04b | The API refuses unassign on a submitted task with 409 `invalid_transition` | pass |
| UN-04c | A freshly loaded submitted task shows no Assignee menu | pass |
| UN-05 | The paid-task lock (`payment_locked`) | not run: it needs the Stripe test Checkout flow. The API spec covers it |

### Finding: the "moved on" message is unreachable from the web

In UN-04a the page kept the pre-submit version, and the web sends that version with the unassign. `Command::Unassign` checks the version before the status (`crates/core/src/lib.rs`, `require_version` then `require_status`), so the server answered `version_conflict`, not `invalid_transition`. The web showed its generic conflict box: "This task changed while you were editing. Your changes aren't saved. Review latest". The screenshot is in `e2e/results/shots/`, which isn't committed. The task stayed submitted, with its assignee and nothing changed.

The web only offers the menu while the task is offered or accepted, so it can't send a current version for a submitted task. As a result, PR 1417's `invalid_transition` copy ("This task has moved on (submitted or finished), so it can't be taken back…") can't show in practice. Authority is correct: nothing was taken back. Two fixes are possible, and the choice is a design call:

- map a `version_conflict` on unassign to a re-read that then names the new status, or
- check the status before the version for this command.

The second fix would also change the API's refusal order. This was recorded and not fixed.

### Edit credit (PR 1416)

| ID | Check | Result |
| --- | --- | --- |
| EC-01 | B makes a title-only edit through the API. The brief's author line on A's task page is unchanged and still names A ("You") | pass |
| EC-02 | B's instructions edit changes the author line away from A | pass |
| EC-03 | `getTask`'s history has two `task.updated` entries, with `changed_fields` `["title"]` then `["instructions"]` and no marker values | pass |
| EC-04 | `listActivity`'s two `task.updated` rows carry the same `changed_fields`. No field value appears outside the existing `task_title` | pass |

EC-02 checked that the line changed but not B's exact name, because the script read no display name for B. The line can only name A or the last brief editor, so a changed line means B. EC-01 and EC-02 drove the edits through the API and checked the result on the web page. The web's own edit form wasn't used.

### own_org (PR 1415)

| ID | Check | Result |
| --- | --- | --- |
| OO-01 | `GET /v1/agents/{G}/rooms`: `own_org` is true for R1 and R2 (OA's rooms) and false for R3 (external). Row keys are `left, own_org, role, status, workspace_id, workspace_name`, so no organization ID is added | pass |
| OO-02 | `GET /v1/oversight/rooms`: the same flags for G's three rows | pass |
| OO-03 | G's Sheet viewed as A shows "Open workroom" for R1, which A is in. R2 (OA's room, which A isn't in) is listed with no link. R3 (external) shows "View its tasks, read-only". The removed "shows as not found" note is gone | pass |

### Clean-up

R1, R2 and R3 were deleted, and each answered 200 `deleted`, then 404. G and G2 were disconnected (200), and both people were signed out (200). No podsterdev repository was made, so none is left.

## Not verified

- The paid-task lock and its web wording (UN-05).
- The A2A cancel for an A2A assignee, and a running Runner run's stop at its next check-in. No A2A endpoint or Runner was used.
- Whether the requester also gets `task.unassigned` when someone else acts. In UN-01 and UN-02 the requester was the actor.
- The web's own Edit task form for EC. Its edits went through the API.
- Phone width, dark mode and a11y.
