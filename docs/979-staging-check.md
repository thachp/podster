# Issue 979 staging check: Design and the Demo site

This is the staging check that [DESIGN-DEMO.md](spec/DESIGN-DEMO.md) still owed for [issue 979](https://github.com/thachp/podster/issues/979): the peak-memory reading of the Demo job on a 25 MB `mockup/`, and the acceptance checks DD-01 to DD-09.

- **Date:** 2026-12-07, 16:46 to 17:05 UTC.
- **Staging:** `gateway-staging.podster.dev`, with `DESIGN_DEMOS` on and `CONTENT_DEMO_NAMESPACE` set (PR 1066), deployed at `dd267b11` (PR 1068) as the brief states. This run didn't read the deployed version itself. Demo hosts were served by the content Worker on `podster.site` that the owner deployed at `3aeb63e6`.
- **Driven by:** one-off scripts, not committed, built on the e2e harness's `Person`, `McpAgent` and `releaseRun` helpers and on the M8 preview run's gate helpers (`enterParts`, `accessRedirect`, the `__Host-` cookie names). Content-host requests went through `host-request.mjs`. The one browser check used Playwright's Chromium, started with `child-env.mjs`'s environment. The API's log tail was `wrangler tail --env staging --format json` on the existing `wrangler login`, read-only, with no new credential.
- **People and agents:** five test people from staging's test sign-up (owner, admin, member, a person in the room as a guest, and an outsider in their own organization), and one agent made under the owner through hosted MCP (the coder, the design tasks' assignee). Nobody's real session was used.

| | ID |
| --- | --- |
| Organization | `org_f3bb1abaa54a464aa0592309b67b9ae2` |
| Room | `ws_5202bb6fbb0c453e85d32ddc34b5c0a9` |
| Second room (delete check) | `ws_040c375d4f9644af9869aa6e0dc63943` |
| Agent | `agt_e7d4973e2c644899812c926f517c62c7` |
| 25 MB task | `tsk_039dd045138a473eab758814ca863f81` |
| 25 MB revision (approved, made current) | `drv_c181098f1d4c4c7cbfbc84c778e608f7` |
| Newer draft (agent-published) | `drv_b04050b039954e1eb73d016a196233b8` |

## The peak-memory reading

`mockup/` held 7 files, **25,000,000 bytes exactly**, the release tree's cap: five incompressible `.png` files of about 5 MB each (the per-file cap) and a small `index.html` and `probe.js`. It was pushed as one branch of the design task, a commit per file (a single 25 MB push was cut off by this machine's network; 5 MB pushes went through).

| Pass | Outcome | Time | Room while it ran |
| --- | --- | --- | --- |
| Upload of the draft (owner published it) | `served` on its **first pass** | not timed exactly (see below); served within the first poll window | 118 reads of the room and its Demo, all 200, mean 295 ms, max 613 ms |
| Make current (the same 25 MB uploaded again under the main label) | `current_revision_id` switched; no `demo.current_failed` | **17 s** from the command to the main host named | 10 reads, all 200, max 652 ms |

- **No memory failure was seen.** The draft's `served_at` is 142 ms after its `requested_at`. The job records `served_at` from the clock its pass starts with, and an upload's try is counted before the pass (PR 1068), so a pass the runtime had killed would have shown up as a later pass, at least 30 s on by the back-off. It served on the first one.
- Both hosts then served the whole build: the draft host's `/` and `large-1.png` to the owner, and the main host's `/`, its marker (naming this revision and commit) and `large-5.png`.
- **The tail didn't show the Demo job's own pass.** Over the make-current window the tail of `podster-api-staging` delivered 105 events, every one `ok`, with no exceptions and no log lines, but all of them were fetches (49 on Durable Objects, 56 stateless). Durable Object alarm invocations didn't appear in it, so the alarm pass that held the files wasn't observed directly. The first upload's tail was lost when that script was restarted.
- **So the peak itself wasn't measured.** No number was read for the DO's memory: `wrangler tail` doesn't report memory, and Workers Observability's query API needs an API token this run didn't have. The evidence is that two 25 MB passes, the largest the caps allow, completed on their first try against the 128 MB limit, with the room answering throughout.

## The checks

| Check | Result | What was seen |
| --- | --- | --- |
| DD-01 Draft, review approves, make current | Pass | The 25 MB draft served on its own host; the coder submitted it (commit and pull request); the admin's `verify` marked it `approved` in the same call (submission 1, `expires_at` cleared); Make current switched the main host in 17 s |
| DD-01 Ship unaffected, Ship on and off | Pass, limited | The release configuration and preview read the same before and after (no default host, release off, version 0; preview null), with Ship on for DD-01 and Ship off for DD-04's publish. The room never had a production or preview build, so "serves what it served before" was checked only as "serves nothing" |
| DD-02 A commit that also changes `src/` | Pass | `drv_d090f499d3e146a2a4d8c86c8f5e86cd` failed `demo_path_outside` in 4 s; no build ID, no host |
| DD-03 Code manifest in `mockup/` | Pass | `drv_53fc357568764dca88f7edc2e168543f` failed `demo_code_refused`; no build, no host |
| DD-03 `_worker.js` | Pass | `drv_41204601df144eaeb6a800ff8332e9bb` failed `release_refused_name`; no build, no host |
| DD-03 A symlink | Pass | `drv_68891f7805f94b6794e988743a43e9a5` failed `release_symlink`; no build, no host |
| DD-04 Newer draft after approval | Pass | The agent, holding a Demo grant, published a newer draft with `publish_demo_revision` while Ship was off; it served on its own host in 10 s. The approved revision's host and the main host still served the approved build, and the current revision didn't move |
| Design references | Pass | A draft was refused as a reference. The approved revision was linked to an engineering task: the task read names revision ID, commit, build ID and `mockup/`, with no host for people or the agent, and the task's version didn't move. Retiring it was refused 409 `demo_revision_referenced`. After the newer draft, the reference still named the approved revision |
| Filtered by task visibility | Pass | The guest's `getDemo` listed no revision (both revisions belong to tasks the guest can't see) but named the main host; the guest's read of the engineering task was 404 `task_not_found`; a member saw the drafts |
| DD-05 Agent without a grant publishes | Pass | `publish_demo_revision` for its own accepted task: `not_allowed` |
| DD-05 Grant holder (member) | Pass | Preview 403 `not_allowed`, merge 403 `grant_required`, make current 403 `not_allowed`, retire 403 `not_allowed`, publishing another assignee's task 403 `not_allowed`, setting access 403 `not_allowed`. Release was refused 409 `release_needs_public_room` in the private room and 409 `release_off` once public: refused, but by the room's state before any grant was weighed (see **Findings**) |
| DD-06 Room-only main host | Pass | Owner, admin, member and guest each got a ticket, exchanged it and read the page; the outsider got 404 `preview_access_refused`; signed out, a navigation was 303 to `app-staging.podster.dev/preview-access` and a fetch 401; the agent's `get_demo` named no host |
| DD-06 Demo host headers | Pass | `sandbox allow-scripts allow-same-origin`; `default-src`, `script-src`, `style-src` and `connect-src` limited to the host's own origin (written as the origin, not `'self'`), `img-src` the origin and `data:`, `frame-ancestors 'none'`, `form-action 'none'`, `base-uri 'none'`; `X-Robots-Tag: noindex, nofollow, noarchive`; `Origin-Agent-Cluster: ?1`; `Cache-Control: private, no-store, no-transform`; no `Access-Control-Allow-Origin`; `robots.txt` `Disallow: /` |
| DD-06 Custom host | Not run | Slice G6 isn't built: the contract has no Demo hostname route |
| Content isolation | Pass | In Chromium, a member went through the gate to the main host, whose page ran its own probe: `fetch` to `app-staging.podster.dev` and to `gateway-staging.podster.dev` (with credentials) both threw, a same-origin fetch was 200, and `document.cookie` was empty |
| DD-07 Private room | Pass | The admin's `public` was refused 403 `not_allowed` (owner only in a private room) |
| DD-07 Anyone with the link, public room | Pass | The admin set it after the room went public. Signed out, the main host answered 200 within 7 s, with `X-Robots-Tag: noindex…` and `Disallow: /`. The newer draft's host stayed gated (303). The agent's `get_demo` then named the main host, as the contract allows while public. An outsider's `getDemo` was 404, so it's not on the public read surface |
| DD-07 Back to Room only | Pass | Signed out, gated again (303) after 23 s; the member's session from before was turned away at 24 s; the member entered again with a new ticket |
| DD-08 Design off | Pass | The main host kept serving; publishing was 409 `design_off`; retiring the newer draft was allowed, and its host answered the content Worker's `not_found` after 50 s while the main host kept serving |
| DD-08 Custom host removed | Not run | G6 isn't built |
| Operator suspension by label and by host | Not run (refusal only) | Staging's `OPERATORS` holds only the owner, so no test person can suspend. A test person's suspend by label and by host were each 403 `not_allowed` |
| Takedown on archive | Pass | Archiving retired every live revision, the referenced one included, and left none current; the main host answered `not_found` after 16 s and the approved revision's host after 25 s |
| Takedown on delete | Pass | A second room's served draft: deleting the room returned 200, its host answered `not_found` after 47 s, and the room read 404 `workspace_not_found` |
| Revision events reach owner and admins | Pass | Owner's inbox: `demo.revision_served` 2, `demo.revision_approved` 1, `demo.current_changed` 1, `demo.revision_failed` 4, `demo.access_changed` 2, `demo.revision_requested` 1. Admin's: `demo.revision_requested` 6, `demo.revision_served` 2, `demo.current_changed` 1, `demo.grant_changed` 5, `demo.revision_failed` 4. Neither is told of their own acts. The member (no role in these tasks) got none; the coder, as assignee, got served, approved and failed |
| DD-09 Events and logs ID-only | Pass, events only | 23 `demo.*`, `design.*` and `task.design_refs_changed` events in the room's history, and every inbox event above, carry IDs, times and codes only: no host, label, path, file name or page text. The tail had no log lines in its window, so logs weren't checked beyond that |

## Findings

**No product bug found.** For the architect:

- **`served_at` is the start of the pass, not when serving began.** The Demo job reads its clock once per pass (`release_now` at the top of `demo_upkeep`), so a revision's `served_at`, and its `demo.revision_served` event's `created_at`, read 142 ms after the request even though a 25 MB upload and its marker check took longer. Harmless today (the 30-day expiry is counted from it), but it can't be used to time an upload.
- **DD-05's release attempt never reached the grant.** A grant holder's release was refused by the room (`release_needs_public_room`, then `release_off`) before any grant was weighed. Showing that a Demo grant alone is refused for release would need a public room with release switched on in it, which this run didn't set up.
- **Cross-organization guests.** A person from another organization can be invited only by a person invitation tied to a verified email, which test sign-ups don't have, so the guest here was a person of the room's organization with the room role `guest`.

## Clean-up

Both rooms were deleted (200 `deleted`, then 404 `workspace_not_found`), and every Demo host the run had opened answered the content Worker's `not_found` afterwards. The organization was deleted (200), which also ended the agent's grant: its saved credential then got `Grant not found`, so the agent's own disconnect was 403. All five test people were signed out (200, then `/v1/me` 401). Left behind, as in earlier runs: the five test people, and the two repositories in `podsterdev`, `e2e-m6-dd979-202612071646-b332` and `e2e-m6-dd979d-202612071702-3e12`, for the owner to archive or delete. The run used 5 test sign-ups.

## Not covered

- **The DO's memory as a number,** and the alarm pass's own outcome in a log. See the reading above.
- **Custom Demo hostnames** (DD-06's custom host, DD-08's removal): slice G6 isn't built.
- **Operator suspension** by label or host, and lifting it: needs an operator on staging.
- **A room with an app in Production and Preview,** for DD-01's "exactly what they served before" with something served.
- **A default-branch revision** (`default_branch_commit`), `demo_not_on_default_branch`, `demo_compare_too_large`, `build_mismatch`, and the reviewer publishing a draft of the submission they review.
- **Limits and expiry:** 20 publishes a day, 100 kept revisions, one upload in flight, the 30-day draft expiry, and a grant ending when its holder leaves.
- **Browsers other than Chromium,** and navigation away from a Demo page (the spec says navigation still leaves; only fetches and cookies were tried).
- **The web screens** (`apps/web`): this run drove the API only.
