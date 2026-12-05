# Issue 958 staging check

Checked on 2026-12-05 (UTC) against staging at `59ce985d` (PR 969's merge), with test people from the staging test sign-up only. It was driven with Playwright (Chromium, headless, 1440×900), using the e2e harness's `Person`/`Target` helpers and `child-env.mjs`. The script was a one-off scratch file and isn't committed. The API calls went through the gateway's dashboard routes with each test person's own session.

## The clean run

| | ID |
| --- | --- |
| Owner | `per_e2e_d5e36d0cb4ff401480477e6a9d6af132` |
| Member (person, role `member`) | `per_e2e_3dd458f2643f4149aebee5d9dfe589cf` |
| Organization | `org_9d2739d87d0a461980e22de46418249b` |
| Room | `ws_c37949071ba3432ba595116cef81637e` |
| Idea | `idea_b79cb39b9afc489e9aa1e9d739db5161` (`IDEA-0001`) |

The result was **26 passed, 0 failed**.

| Check | Result | What was seen |
| --- | --- | --- |
| Features order | Pass | Settings › General › Features showed one switch each, in the order Cycles, Ideas, Decisions, Ship |
| 1. Ideas on, then an idea submitted | Pass | The owner turned Ideas on in the web app and sent an idea from the web form (`POST …/ideas` 200). The API listed it as `new` |
| 1. Ideas off refuses new submissions (API) | Pass | `POST …/ideas` was refused with 409 `ideas_off`, for the owner and for the member |
| 1. Ideas off refuses new submissions (web) | Pass | The Ideas page showed no "Send an idea" button and showed the "Ideas are off." notice, for both the owner and the member |
| 1. Existing idea kept | Pass | The API answered `enabled: false` and still listed the idea as `new`. The owner's Ideas page still listed `IDEA-0001` |
| 2. One toast, right wording, nothing inline | Pass for all 8 changes | Each change showed exactly one toast. Nothing appeared under the switch: no `role="alert"`, an empty `role="status"`, and the toast's words nowhere in Features |
| 2. Saved state after a reload | Pass for all 8 changes | |
| 2. Sidebar entry | Pass | Ideas, Decisions and Ship disappeared from the Workroom sidebar after a reload while off, and came back once on again. Cycles has no sidebar entry, so this didn't apply to it |
| 3. Member can't change switches (web) | Pass, with a note | The member's Features showed no switch controls at all. Each row showed its state as text ("On"/"Off") with who can change it. They weren't disabled switches: the web renders it this way on purpose for anyone who can't manage (`PlanningSwitch` and `ShipSwitch`) |
| 3. Member can't change switches (API) | Pass | `PUT` to `planning`, `decision-log`, `ideas/settings` and `ship` all answered 403 `not_allowed`, and `policy_version` stayed at 12 |

These were the toasts, each matching the PR's and the issue's wording:

- Ideas on: "Ideas turned on. People here can send ideas." (seen twice)
- Ideas off: "Ideas turned off. New submissions are closed, and existing ideas are kept." This is the issue's exact wording.
- Cycles on: "Cycles turned on. The Board shows the current cycle."
- Cycles off: "Cycles turned off. Every cycle and each task's cycle are kept."
- Decisions off: "Decisions turned off. Nothing can be proposed or changed, and every record is kept."
- Decisions on: "Decisions turned on. Every record is back as it was."
- Ship off, after its confirm: "Ship turned off. The live release keeps serving."
- Ship on: "Ship turned on. Releases, previews and the app's settings are back as they were."

## Earlier attempts

Four earlier attempts each used a new owner, member, organization and room. Each one cleaned up after itself.

- `ws_385d141f62a444cca2a568b1ffef8eb5`: the harness waited for `networkidle`, which the app never reaches, so it stopped before any check. This was a harness fault.
- `ws_c916b91525194632888f050e359e7b33`: turning Ideas on didn't show the switch as on and enabled within 20 s, and the run stopped there. No diagnostics were captured. The same change settled well within the time limit in the next three runs, so this one wasn't reproduced and isn't recorded as a bug. It could have been a slow refresh on staging.
- `ws_4b1ae03e6a234dd78e22ec4912368723`: the script clicked "Send an idea" before the page had hydrated. This was a harness fault.
- `ws_16fae2f3c42a4eaeb0b0c22c23b5f1eb`: the script read the wrong field name for the ideas list (`items` instead of `ideas`). This was a harness fault. Every product check that run made passed.

## Bugs

None found.

## Clean-up

The owner deleted all five rooms (`POST …/delete` 200 `deleted`). Each one then answered 404 `workspace_not_found`. All five organizations were deleted too (200). The run used 10 test sign-ups.

## Not covered

- **Screen readers:** a real screen reader wasn't run. The only check was that the toast lives in `role="status"` with `aria-live="polite"`.
- **Failure toasts:** a refused or conflicting change, with its error toast, wasn't run on staging.
- **Search:** ⌘K's Ideas entry wasn't checked. Only the sidebar was.
- **Admins:** a human admin wasn't checked. Only the owner and a person member were.
- **Viewports:** only a desktop width was used. A phone width and dark mode weren't checked.
