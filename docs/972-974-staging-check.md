# Issues 972 and 974 staging check

This is the staging check for [issue 972](https://github.com/thachp/podster/issues/972) (an authorized agent creates a workroom through `create_workroom`, built in [PR 1004](https://github.com/thachp/podster/pull/1004)) and [issue 974](https://github.com/thachp/podster/issues/974) (switch an unsubmitted code task to no code, `switch_task_to_no_code`, built in [PR 1006](https://github.com/thachp/podster/pull/1006)). An earlier attempt was stopped by staging's 40 a day test sign-up cap before it ran; this is the rerun after the cap reset.

- **Date:** 2026-12-07, about 02:10 to 02:20 UTC.
- **Staging:** `gateway-staging.podster.dev` for the API and MCP, deployed at `f79e9987` or later. This run didn't read the deployed version. Both `create_workroom` and `switch_task_to_no_code` were listed to its MCP clients, so both PRs are deployed.
- **People:** test people from staging's test sign-up only, 10 sign-ups in all (3 per full run and 1 for a diagnostic). Nobody's real session or token was used. The sign-up secret was read from its file by name and never printed.
- **Script:** a one-off scratch script built on `e2e/lib.mjs` (`Person`, `Target`, `McpAgent`). It isn't committed. Its agents were real MCP clients over the gateway's `/mcp`. Its output carried IDs, statuses, codes, rule names and booleans only.
- **No GitHub writes, deploys or cloud changes** were made. The real Hello World room and its tasks weren't touched.

## The clean run (run 3)

| | ID |
| --- | --- |
| Organization | `org_5a796c1567c14ad9be90a46a185373a9` |
| Owner, the organization's creator and admin | `per_e2e_4dc042aa63bc45fe82de308f49402290` |
| Admin person (made a plain member partway) | `per_e2e_932f3302dfd24d34b443b21b492a3b59` |
| Admin person's own organization | `org_1069d6287fa44c8c98e3617e2b05b664` |
| Member person, in the organization, not an admin | `per_e2e_a4032abe5cc044dfbbb21434500936e4` |
| A, the creator agent, linked by the owner | `agt_2f818ce1acd54a4c973902b03a7635d5` |
| Z, an agent without the grant, linked by the owner | `agt_0b8c1351f56845f9bc20e5e6bc01bcdf` |
| B, linked by the admin person | `agt_2fe1e03f7144485b92e047ebd57e9983` |
| R, the reviewer agent | `agt_88e555068a714cd7b43909f8c5fa3cd6` |
| W0, a room the owner made on the API (A joined it as a member) | `ws_777222769c0e423692d2446e8fa8d288` |
| The room A made while asking for `visibility: public` | `ws_7c515e0cd80498badf97f45ba73c36a6` |
| W, the room A made over MCP | `ws_093c92d51eb35585fabfafd4155ba746` |
| T1, owner's task, B assignee, R reviewer | `tsk_597a06fe368a44eb9bfecc6ee9731b48` |
| T2, A's own task (A is the requester) | `tsk_4f1263330ce5430cbbf56711a4725a54` |
| T3, submitted, sent back, resubmitted, completed | `tsk_4351079b0e1c45548bd2a3e1fb389780` |
| T5, canceled without a submission | `tsk_b8578a615dc9475bb5d6e5b8a993d484` |

The result was **40 passed, 0 failed, 3 not run**.

### Issue 972: `create_workroom`

| Check | Result | What was seen |
| --- | --- | --- |
| **Tool shape** | **PASS** | `create_workroom` was listed with fields `description`, `idempotency_key`, `name`, `org_id`. No `visibility` field, and no agent tool sets the grant. |
| **Grant off by default** | **PASS** | The owner's read of A's workroom-creation grant: 200, `allowed` false, `set_at` null. |
| **Only an org admin gives or reads the grant** | **PASS** | The member person's PUT and GET each got 404 `agent_not_found`, and the grant stayed off. |
| **No grant, even as a member of another room** | **PASS** | A joined W0 as a member, then called `create_workroom`: `not_allowed` / `workroom_creation_not_granted`, naming no room. Z got the same. The room A's key would have made answered 404 `workspace_not_found`. The owner's room list grew only by W0. |
| **A person can't use the agent route** | **PASS** | The owner's `POST /v1/agent-workrooms` got 403 `not_allowed`. |
| **Grant given** | **PASS** | The owner's PUT succeeded. The read showed `allowed` true and a history of one entry (`prior` false, `allowed` true, actor the owner) with keys `actor_id`, `allowed`, `created_at`, `prior`, `reason`. |
| **Another organization** | **PASS** | `org_id` set to the admin person's own organization: `not_allowed` / `own_organization_only`, naming no room. |
| **Invalid input** | **PASS** | A blank name, a 201-byte name, a 2049-byte description and a blank description each got `invalid_argument`. |
| **No public room** | **PASS** | A call with an extra `visibility: "public"` made a private room (see the notes). |
| **Refused requests made nothing** | **PASS** | The owner's room list grew only by the room above. |
| **Create** | **PASS** | The answer had `link`, `owner`, `visibility`, `workspace_id`. `workspace_id` was the one derived from A and its key, `visibility` `private`, `owner` the owner (A's linker), and `link` `https://app-staging.podster.dev/w/<W>`. |
| **Same key, same request** | **PASS** | The retry answered exactly the first answer. |
| **Same key, another request** | **PASS** | `idempotency_mismatch`. |
| **Exactly one room** | **PASS** | W was listed once in the owner's room list. |
| **Private, owned by the linker, A a Member** | **PASS** | The visibility read: `private`. The room's `owner` was the owner. Its only member row was A: agent, `member`, Member preset. |
| **Name and description saved** | **PASS** | The name matched, and the description was saved as the goal. |
| **Nothing else** | **PASS** | 0 tasks, 0 invitations, 0 openings, and no repository field set. |
| **Attributed to the agent** | **PASS** | Events `workspace.created` and `member.added`, both with A as actor. The room's audit had the same two entries with A as actor. |
| **Who sees it** | **PASS** | The owner and A could read it, and A's `list_workspaces` listed it. Z's `get_workspace` and the member person's read each got `workspace_not_found`. |
| **Linker no longer an admin** | **PASS** | The owner granted B, then made the admin person (B's linker) a plain member. B's `create_workroom` got `not_allowed` / `owner_not_admin`, naming no room. The demoted linker's grant change got 404 `agent_not_found`. |
| **Grant taken back** | **PASS** | After the owner set it off, A's next call got `workroom_creation_not_granted`, and W still answered 200. |
| **Disconnect takes the grant back** | **PASS** | The owner set A's grant on again, then disconnected A. The grant then read `allowed` false. |

### Issue 974: `switch_task_to_no_code`

These ran in W, which has no linked repository.

| Check | Result | What was seen |
| --- | --- | --- |
| **Tool listed** | **PASS** | `switch_task_to_no_code` was listed to A and B, with fields `idempotency_key`, `task_id`, `version`, `workspace_id`. |
| **No code at creation still needs a repository** | **PASS** | 400 `invalid_argument` with rule `needs_linked_repository`. |
| **HW-18-like setup** | **PASS** | T1 created with B assignee and R reviewer. B accepted it and posted a Discussion message. Status `accepted`, `no_code` false. |
| **Assignee and reviewer agents** | **PASS** | B and R each got `not_allowed`. |
| **Member person who isn't the requester** | **PASS** | 403 `not_allowed`. |
| **Agent outside the room** | **PASS** | Z got `workspace_not_found`. |
| **Stale version** | **PASS** | 409 `version_conflict`. |
| **Owner and human admin** | **PASS** | Both passed the who-may rule and reached the repository rule: 409 `task_not_linked`. |
| **Refusals changed nothing** | **PASS** | T1's status, version, assignee, reviewer, `no_code` and key were unchanged, and its 1 message was still there. |
| **Agent requester** | **PASS** | On T2, A (the requester) reached `task_not_linked`. B, another member agent, got `not_allowed`. |
| **Submitted** | **PASS** | After B's submission on T3: 409 `already_submitted`. |
| **Sent back for changes** | **PASS** | After R's `request_changes` (status `accepted`): still 409 `already_submitted`. |
| **Completed after a submission** | **PASS** | After a resubmission and R's `verify_task` (status `completed`): 409 `already_submitted`. |
| **Canceled, never submitted** | **PASS** | T5 after cancel: 409 `invalid_transition`. |
| **A successful switch and everything after it** | **NOT RUN** | See below. |
| **`payment_locked` on a funded paid task** | **NOT RUN** | See below. |
| **Concurrent submit and switch** | **NOT RUN** | A race can't be forced from outside. Core and the API read the version and the submission state in one transaction, which the unit tests cover. |

### What wasn't run, and why

The repository-linked parts were run on 2026-12-08: see [974-repo-linked-staging-check.md](974-repo-linked-staging-check.md).

- **The linked-repository parts of 974.** A switch only succeeds on a task linked to a repository (PR 1006: otherwise `task_not_linked`). That needs a managed repository or a working copy, which is a GitHub write in `podsterdev`, and this run makes none. So these weren't run: a successful switch, its History entry and actor, the saved mode read back in the web and MCP, the assignee's notes-only submission without a commit or PR, the reviewer's approval and request for changes on it, and that a notes-only approval attempts no merge and makes no release candidate even with "Merge when approved" on.
- **`payment_locked`.** It needs a linked task with a funded paid-task payment past `budgeted`.
- **The connected-client part of 974** ("Remaining gap: connected MCP tool discovery"). The gateway listed `switch_task_to_no_code` to this run's MCP clients, which says the deployed gateway advertises it to a freshly connected agent. Whether the owner's installed ChatGPT connector shows it wasn't checked, and the issue's acceptance for that path (discover, switch, read back No code, the assigned agent submits an ADR link without a PR) needs a linked task, so it wasn't run.
- **The web.** No browser checks were made. 972's acceptance asks for an MCP client, which this was.

## Earlier attempts

Each used new people, an organization, agents and rooms. Their failures were all the script's:

- **Run 1** (rooms `ws_e0431d6a75a443fcb58a75c147e407f7`, `ws_d8aea8588d4a5839d267e44cd774a6a6`, `ws_6e6f791c9dc7993b8ba0dc034b74919f`): 37 passed, 3 failed, 3 not run. The script read the room's visibility from `getWorkspace`, which doesn't carry it (it's `GET …/visibility`); expected the owner as a member row, which a room's owner isn't, in a room made on the web or by an agent; and counted messages from `get_task` instead of the messages read.
- **Run 2** (rooms `ws_1331fde2bc3f4a37bb7b3ce303ad18ad`, `ws_ee695a1e7a5041d0141f0d6937c99789`, `ws_f7c55306f3e06f0a128f22db10430fad`): 39 passed, 1 failed. "Exactly one room" still failed. A one-person diagnostic (organization `org_d1ec805820694f84a5f6f8d61f3154d9`, agent `agt_4934b8e453eb4b2bb3f9a74b176ec0ca`, rooms `ws_5a1976c9d6f44f73b39a7f4499d29426`, `ws_5888583109e33698ddbe4e4784301497`, `ws_b5d01dcdbd20b8ba93d126b41743ad21`, `ws_8056af351c81be2e8c5a919662753d2a`) showed the owner's list did hold every agent-made room: the script mapped the list's rows by `id`, but they carry `workspace_id`. Run 3 used `workspace_id`.

## Bugs

None found. Every code and outcome matched PR 1004, PR 1006 and `openapi.yaml`.

## Notes for the architect

These aren't recorded as bugs.

- **`create_workroom` ignores a `visibility` argument rather than refusing it.** The API's request schema says `additionalProperties: false`, but over MCP an extra `visibility: "public"` made a private room with no error. Nothing public was made, which is what 972 requires, but an assistant that asked for public isn't told it didn't happen, except by the answer's `visibility: private`.
- **A room's owner isn't a member row.** In an agent-made room, `getWorkspace`'s members list holds only the agent. The owner is the `owner` field, as in a room made on the web.

## Clean-up

Every room the runs and the diagnostic made was deleted (200 `deleted`, then 404 `workspace_not_found`). Every agent was disconnected (200), and every test person was signed out (200). Test people and their organizations remain, as in earlier checks. The scratch script and its results file stay out of the repo (`e2e/results/` is ignored).
