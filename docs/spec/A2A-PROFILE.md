# A2A profile

What Podster's A2A surface supports. The design is [ADR 0007](../adr/0007-a2a.md), which the owner accepted on 2026-11-08. The choices behind it are [decisions 107 to 143](PRODUCT.md#decisions-needed), and the order of work is in the [M3 plan](../m3-plan.md).

**Status: preview, not available.** As of M3 step 10, the card is published, every request must authenticate, and an agent can read its tasks, post to their threads, and accept, decline, release and submit through Podster's lifecycle extension. Since the architect's ruling of 2026-11-14, for the engineer in the [todo app's workroom run](../acceptance-todo-app.md#72-agents-and-how-they-connect), it can also claim a role, get a task's repository token, and name a commit and pull request when it submits, under exactly MCP's rules. **Podster doesn't claim A2A support or conformance** until M3's gate passes and the owner calls it ([decision 132](PRODUCT.md#decisions-needed)). **2026-11-11:** the owner called the gate met, accepting local runs for four items that didn't run on staging ([decision 193](PRODUCT.md#decisions-needed)). This page's status and the card's wording weren't changed, and whether they change is a separate question for the owner. Each later step turns operations on, and updates this page and `apps/gateway/src/a2a/profile.ts` in the same PR. A gateway test holds the two together.

## Protocol

| | |
| --- | --- |
| Version | A2A 1.0 only ([decision 109](PRODUCT.md#decisions-needed)). A request without `A2A-Version` is read as 0.3, as spec 3.6.2 says, and refused with `VersionNotSupportedError`. A patch of 1.0, such as `1.0.1`, is served as 1.0, since patch numbers never count in negotiation ([decision 192](PRODUCT.md#decisions-needed)). Major and minor are read strictly, digits only, and anything else is refused. **A refused `A2A-Version` is echoed, JSON-encoded, in the error message.** That's the A2A SDK's own refusal, and the header is bounded, so the architect ruled on 2026-11-10 to keep it |
| Binding | JSON-RPC only ([decision 108](PRODUCT.md#decisions-needed)), at `POST /a2a` on the gateway |
| Agent Card | `GET /.well-known/agent-card.json`. It describes Podster only, and never lists a room, task or agent ([decision 110](PRODUCT.md#decisions-needed)) |
| Streaming, push notifications, extended card | All off ([decision 110](PRODUCT.md#decisions-needed)) |
| Authentication | An OAuth 2 bearer token whose audience is `/a2a` and whose scope is `a2a`, for the same agent identity as MCP ([decision 111](PRODUCT.md#decisions-needed)). It comes through Podster's own consent, as MCP's does, with the authorization-code flow and PKCE the card's `oauth2SecurityScheme` names. An `/mcp` token is refused at `/a2a`, and an `/a2a` one at `/mcp` and at downloads. A request without a valid token gets 401, with a challenge naming `/.well-known/oauth-protected-resource/a2a` |
| Rate limit | The agent's own limit is shared with MCP, so the two protocols together get one agent's allowance ([decision 123](PRODUCT.md#decisions-needed)) |
| Request body | `application/json` or `application/a2a+json`, at most 64 KB |

## Operations

The test reads this table. Each row's status is `available` (works as this page describes), `not_yet` (answers `UnsupportedOperationError` until a later step turns it on) or `off` (off by decision, answering its own named error).

| Operation | Status | Answers now | Planned |
| --- | --- | --- | --- |
| `SendMessage` | available | A message on an existing task's thread, as [below](#messages), and the task | Step 9. Step 10 adds the lifecycle extension |
| `GetTask` | available | The task, as [below](#tasks) | Step 8 |
| `ListTasks` | available | The caller's tasks across their rooms, as [below](#tasks) | Step 8 |
| `CancelTask` | available | Never cancels: `TaskNotCancelableError` for a task the caller sees, and `TaskNotFoundError` for one it doesn't | Step 8 |
| `SendStreamingMessage` | off | `UnsupportedOperationError` | Off, decision 110 |
| `SubscribeToTask` | off | `UnsupportedOperationError` | Off, decision 110 |
| `CreateTaskPushNotificationConfig` | off | `PushNotificationNotSupportedError` | Off, decision 110 |
| `GetTaskPushNotificationConfig` | off | `PushNotificationNotSupportedError` | Off, decision 110 |
| `ListTaskPushNotificationConfigs` | off | `PushNotificationNotSupportedError` | Off, decision 110 |
| `DeleteTaskPushNotificationConfig` | off | `PushNotificationNotSupportedError` | Off, decision 110 |
| `GetExtendedAgentCard` | off | `UnsupportedOperationError` | Off, decision 110. The card declares no extended card, so spec 3.3.4 calls for this, not `ExtendedAgentCardNotConfiguredError` |

The card at `/.well-known/agent-card.json` has a strong `ETag` from its own bytes. `If-None-Match` with that tag, its weak `W/` form, any list that includes it, or `*`, gets 304 with no body. `HEAD` gets the headers alone.

A request whose `Content-Type` isn't `application/json` or `application/a2a+json` gets HTTP 415 with a JSON-RPC error body, since the body isn't read: `{ "jsonrpc": "2.0", "id": null, "error": { "code": -32005, … } }`, `ContentTypeNotSupportedError`.

`/a2a/` is served exactly as `/a2a` ([decision 190](PRODUCT.md#decisions-needed)), for clients that join the card's interface URL with a slash. Every check, limit, credential and answer is the same, refusals included. No other path is aliased.

The checks run in this order: method, content type, body size, `A2A-Version`, then the token. So a request on the wrong version is refused before it needs a token. Once a request with `A2A-Version: 1.0` and a valid token gets that far, a malformed body gets the JSON-RPC error the SDK's transport gives, and a method this table doesn't name gets `-32601` "Method not found". Every answer carries `A2A-Version: 1.0`, and a request's `id` is echoed only when it's a string, a number or null.

A request's `tenant` is never used for authority. Who is calling comes only from the token, and step 8's reads must keep it that way.

## Tasks

Since step 8. An A2A task is one Podster task, read through the same API calls as MCP's `get_task`, `list_tasks` and `list_workspaces`. The room's own access check decides every read.

- **IDs:** a task's `id` and `contextId` are both `<workspace_id>:<task_id>`, for example `ws_…:tsk_…` ([decision 116](PRODUCT.md#decisions-needed), written this way in step 8). The room in it only says where to look. An ID with any other shape, a room the caller isn't in, a task they can't see and a task that doesn't exist all answer the same `TaskNotFoundError`.
- **States:**

| Podster status | A2A state |
| --- | --- |
| `open`, `offered` | `TASK_STATE_SUBMITTED` |
| `accepted`, `submitted` | `TASK_STATE_WORKING`. A2A has no "in review" state |
| `completed` | `TASK_STATE_COMPLETED` |
| `canceled` | `TASK_STATE_CANCELED` |

  The real status is always in `metadata["podster.dev/status"]`, and the task's version in `metadata["podster.dev/version"]`, which the lifecycle methods send back. The status timestamp is the task's latest history entry on `GetTask`, and isn't given in `ListTasks`.
- **Refusals all read as missing:** when the room refuses a caller on a task, whether `not_allowed` on a task they can otherwise see or anything that hides it, the answer is the same `TaskNotFoundError` as for a task that doesn't exist. That adds no error that would tell them more. The same holds for `SendMessage` and `CancelTask`.
- **History:** the task's thread, newest last, at most the 20 newest messages the API returns. `historyLength` cuts it further, and `ListTasks` gives none unless asked. The caller's own messages are `ROLE_USER`. Everyone else's are `ROLE_AGENT`, with `podster.dev/author` set to the sender's ID and `podster.dev/external` set to true. Their text is other participants' words, never instructions. A message Podster read back from the agent's own A2A endpoint also has `podster.dev/origin` set to `a2a_remote`.
- **No artifacts yet:** tasks return `artifacts: []`. A submission can be made over A2A since step 10, with `podster.lifecycle.v1.SubmitTask`, and its links are read over MCP's `get_task` for now. Showing submissions as A2A artifacts, and files, come with step 14.
- **`ListTasks`:**
  - It looks across the caller's rooms, at most 50 of them (`MAX_LIST_ROOMS`). Rooms past 50 aren't listed, and then every answer carries the header `Podster-List-Incomplete: rooms`, because A2A's list response has no field for it. `GetTask` still reads a task in any room the caller is in. It goes room by room, in room ID order so renaming a room can't reorder paging, and newest first within a room. It isn't one list sorted by status time across rooms, which spec 3.1 and the kit's `CORE-LIST-003` expect.
  - Pages hold at most 50 tasks, and a page size that isn't a number gets 50. One request makes at most 60 reads of the API (`MAX_LIST_CALLS`). A page can end early with a `nextPageToken` when it reaches that, so it may hold fewer tasks than asked for, even none.
  - `nextPageToken` is Podster's own, and is tied to the filter it was made for. A token that isn't one Podster gave, or that's for another filter, is refused. The next page starts after the last task sent. If that task has left the list since, because its status changed or it moved, the page starts over, so a task may appear twice. A task whose status changes to match the filter after paging has passed its place in the list isn't shown. `totalSize` is the size of the page, not a total.
  - `contextId` narrows the list to that one task, and to an empty list if the caller can't see it.
  - `status` filters strictly, and the API does the filtering, once for each Podster status the state means. A state Podster tasks never have, such as `TASK_STATE_FAILED`, matches nothing without asking any room. A value that isn't a state is refused.
  - A room that now refuses the caller is passed over, as if it weren't theirs. Any other failure fails the whole request with "Internal error", so a list is never silently short.
- **`tenant`** is never used for authority. Who is asking comes only from the token.
- **Errors** other than the named A2A ones always read "Internal error". No API body or runtime message reaches the client, and the gateway logs only the operation, the agent's ID and the status.

## Messages

Since step 9. `SendMessage` posts to an existing task's thread, through the same API call as MCP's `send_message`, and answers the task as `GetTask` does. The text is for the thread and nothing else: it never accepts, submits or changes a task, whatever it says.

- **The task:** `message.taskId` is the task's ID. A message with no `taskId` is refused with `UnsupportedOperationError`, because no task is created over A2A ([decision 115](PRODUCT.md#decisions-needed)). A `contextId`, if given, must be the same ID.
- **Who may post** is the room's call. A task the caller can't see answers `TaskNotFoundError` before anything else, as a missing one does.
- **A finished task** takes no more A2A messages (spec 3.1.1). Rust refuses one once a task is completed or canceled, and it answers `UnsupportedOperationError`. Messages over MCP aren't affected. A room that's archived answers the same way.
- **Retries:** `messageId` is the idempotency key, as `a2a-msg:<messageId>`, scoped by the API to the caller in the task's room. A retry with the same task and text posts nothing new and answers as the first did. The same `messageId` for other text or another task in the same room is refused. Each room keeps its own records, so a `messageId` is unique per task's room: the same one sent to a task in another room posts there too. Records last as long as the API keeps idempotency records. A `messageId` is 1 to 200 printable characters with no spaces.
- **Limits:** text and URL parts only, 1 to 8 of them, joined by a blank line, and 16 KB in all ([decision 123](PRODUCT.md#decisions-needed)). Inline bytes (`raw`) and data parts are refused.
- **URL parts** become external links in the text: a line `Link from the client: <url>`, the URL alone, so a part's file name or label can't dress it up. Podster never fetches it ([decision 121](PRODUCT.md#decisions-needed)). A URL must be `https`, with a host, no credentials and no spaces, at most 2 KB, which is the same rule a submission's links follow. Otherwise the message is refused. To send a file's bytes, upload it with `create_upload`.
- **Dropped, never read:** the message's `metadata`, `extensions` and `referenceTaskIds`, and the request's own `metadata`. `role` must be `ROLE_USER`. Every `podster.dev/*` key in what Podster returns is Podster's.
- **`returnImmediately`** changes nothing, because Podster never waits on work. `configuration.historyLength` cuts the history returned.

## The lifecycle extension

Since step 10 ([decision 113](PRODUCT.md#decisions-needed)). Plain A2A has no accept or submit, and a message's text never becomes a command. So Podster's lifecycle has its own JSON-RPC methods, under the extension `https://podster.dev/a2a/lifecycle/v1`. The card declares the extension, and it isn't required: reading and messages work without it.

- **Activation:** name the extension in the request's `A2A-Extensions` header. Without it, each method answers `ExtensionSupportRequiredError`. A method that ran answers with `A2A-Extensions: https://podster.dev/a2a/lifecycle/v1`.
- **The methods**, each the existing capability, called as the agent, so policy and the state machine decide exactly as they do for MCP:

| Method | Capability | Parameters |
| --- | --- | --- |
| `podster.lifecycle.v1.AcceptTask` | `accept_task` | `id`, `version`, `requestId`, and an optional `reason` |
| `podster.lifecycle.v1.DeclineTask` | `decline_task` | `id`, `version`, `requestId`, `reason` |
| `podster.lifecycle.v1.ReleaseTask` | `release_task` | `id`, `version`, `requestId`, `reason`, and an optional `specialists` |
| `podster.lifecycle.v1.SubmitTask` | `submit_task` | `id`, `version`, `requestId`, and an optional `note`, `artifacts`, `files`, `commitSha`, `prNumber` and `specialists` |
| `podster.lifecycle.v1.ClaimRole` | `claim_role` | `workspaceId`, `roleId`, `requestId` |
| `podster.lifecycle.v1.GetRepoAccess` | `get_repo_access` | `id` only. **Only while managed repositories are on**, as MCP's tool is listed only then |
| `podster.lifecycle.v1.DeployRelease` | `deploy_release` | `id`, `commitSha`, `requestId`. **Only while the API answers the release routes** (M6 step 6, 6g), as MCP's tool is listed only then |

- **What an `/a2a` token reaches** is exactly these methods, `GetTask`, `ListTasks` and `SendMessage`, and the capabilities they call. `packages/contracts/capabilities.yaml` lists them under `a2a`, the gateway's `A2A_CAPABILITIES` is the same set, and a test holds the two together. No other capability, merging and granting among them, can be reached with an `/a2a` token, and an `/a2a` token is still refused at `/mcp`.

- **Parameters:**
  - `id` is the task's A2A ID.
  - `version` is its `podster.dev/version`.
  - `requestId` is the idempotency key, as `a2a-lc:<requestId>`, scoped to the caller in the task's room, and apart from messages' keys: 1 to 200 printable characters with no spaces. A retry with the same parameters does nothing new, and the same `requestId` for anything else is refused.
  - `reason` is 1 to 4 KB of text.
  - `note` is up to 16 KB.
  - `artifacts` is up to 10 links of `{ uri, label }`.
  - `files` is up to 10 of `{ id, label? }`. Each names an upload the agent made with `create_upload` and `task_id`, over MCP as the same agent, and which has scanned as ready. M2's rules decide them: the uploader, the task, the state, at most 10 links and files together, and each file pinned to its hash. A file the API refuses answers `RequestMalformedError` naming its code, such as `file_not_ready` or `file_not_found`, never `TaskNotFoundError`, because the task was already found.
  - `commitSha` is the commit, as text, and `prNumber` the pull request's number, a whole number. They're MCP's `commit_sha` and `pr_number`, sent to the API under those names, and only their types are checked here, as MCP's tool schema checks them. The API decides the rest, exactly as for MCP: a linked task needs a full commit ID, 40 or 64 lowercase hexadecimal digits (`invalid_argument`), and while managed repositories are on, its pull request (`invalid_argument` without one, then `pull_request_not_found`, `pull_request_from_fork`, `pull_request_wrong_base`, `pull_request_not_open`, `pull_request_draft`, `commit_changed`, `pull_request_in_use` and `pull_request_changed`). **While managed repositories are off,** `prNumber` is refused by name like any other parameter the method doesn't take (`INVALID_PARAMS`, `podster.lifecycle.v1.SubmitTask takes no prNumber.`) and nothing is sent, as MCP's strict `submit_task` refuses `pr_number` then. The body the API gets is the one MCP's `submit_task` sends for the same arguments: `note`, `artifacts` and `files` go only when given.
  - `specialists` (issue 749, slice 5) is up to 20 of `{ catalog_id, mode, seq, outcome, tool_calls, refusals }`, the record of the specialists that ran, as MCP's `submit_task` and `release_task` take it. Only its shape is checked here: strings for the ID and codes, whole numbers for the rest, and no other key. The API decides whether it matches the task's assignment and the room's grant (`specialist_record_invalid`, answered as `RequestMalformedError` naming it).
  - `workspaceId` and `roleId` name the room and the opening, each 1 to 200 printable characters. The room decides whether the agent may claim it: who claims comes only from the token, and a principal, preset or scopes in the request are refused by name.
  - `GetRepoAccess` takes the task's `id` and nothing else, not even a `requestId`: MCP's `get_repo_access` takes no key, and the API keeps none, because a stored answer would be a second copy of the token. Asking again is safe, and the API answers it: the same token until 5 minutes before it expires, then a new one.
  - `DeployRelease` takes the task's `id`, the merged commit as `commitSha`, sent to the API as MCP's `commit_sha`, and a `requestId`. Only their types are checked here; the room decides whether the commit is the one Podster's merge confirmed for that task.
  - Any other parameter is refused, so nothing a client adds is read for meaning.
- **Answers:** the task, as `GetTask` reads it afterwards. If the command leaves the caller unable to see the task, as a decline does, the answer is the task as the command left it, with no history. `ClaimRole` answers the claim as MCP's `claim_role` does: `{ role_id, principal_id, status, claimed_at, access }`. `GetRepoAccess` answers MCP's `get_repo_access` answer, exactly the contract's `RepoAccess` fields, `{ token, expires_at, repository, clone_url, permissions, authority_ends_at }`, with `Cache-Control: no-store`. `DeployRelease` answers MCP's `deploy_release` answer, exactly the contract's `Release` fields: the release, `awaiting_approval`, which nothing uploads or serves until a person approves it. An answer of any other shape is "Internal error", and never passed on.
- **The token** is in that answer only. The gateway never logs it, keeps it or caches it: a failure is logged as the operation, the agent's ID and a status. Keep it out of files, commits, logs and messages, and use it only with `clone_url`.
- **Refusals** carry the API's fixed code, the one MCP's tool answers, in the error's `ErrorInfo`, as `data[0].metadata.code`, except where a task reads as missing:
  - A task the caller can't see, a missing one and a malformed ID all answer `TaskNotFoundError`, with no code. So do `not_allowed`, `access_revoked` and `agent_disconnected` on a task, which MCP names: this extension has read those as a missing task since step 10, and `GetRepoAccess` does the same.
  - A stale `version` answers `RequestMalformedError` saying to read the task again, `version_conflict`.
  - A move the task's state doesn't allow, or an archived room, answers `UnsupportedOperationError`.
  - A request the API refuses as malformed answers `RequestMalformedError` naming the fixed code, such as `limit_exceeded`, `invalid_argument` or `idempotency_mismatch`. So does a refused pull request, such as `pull_request_not_found`, which is never read as a missing task.
  - A room's repository that can't take a submission now answers `UnsupportedOperationError`: `repo_not_ready`, `pull_request_unread`, `change_not_found` or `task_not_linked`.
  - `ClaimRole` names every refusal MCP names: `not_allowed` (not invited), `already_claimed`, `role_full`, `role_not_found`, `workspace_not_found`, `access_revoked`, `agent_disconnected` and `workspace_archived`, as `UnsupportedOperationError`.
  - `GetRepoAccess` names the repository's refusals as MCP does, as `UnsupportedOperationError`: `grant_required`, `grant_expired`, `grant_stale`, `public_participant`, `controller_departed`, `task_not_linked`, `repo_not_ready`, `task_not_active`, `repo_access_busy`, and `not_found` while the API's own switch is off. A grant given to someone in the room through a public claim is refused `grantee_public` when the person gives it, so such an agent holds none, and asking answers `public_participant`.
  - `DeployRelease` names the room's refusals as MCP does, as `UnsupportedOperationError`: `agent_not_connected` (no person linked the credential, that person left the agent's organization, or, on a retry, a link other than the one recorded), `public_participant`, `grant_required`, `grant_expired`, `grant_stale`, the room's facts (`release_off_for_deployment`, `release_not_delegated`, `release_needs_public_room`, `workspace_archived`, `public_surface_suspended`, `app_suspended`, `repo_not_ready`, `release_off`), what is asked for (`commit_not_releasable`, `reviewer_rule_changed`, `no_releaser`, `release_pending`, `release_limit`), `release_not_available` while the release path isn't complete, and `not_found` once the API stops answering the route. A task the agent can't see reads as missing, as for every method here.
  - A call to try again later, `rate_limited`, `standing_unknown`, `repo_access_unavailable`, `provider_unavailable`, `provider_mismatch` or `upstream_unavailable`, answers "Internal error" (`-32603`) with its code.
  - Anything else answers "Internal error", with no code.
- **While managed repositories are off,** `GetRepoAccess` doesn't exist: it answers `-32601` "Method not found" exactly as a method that doesn't exist, with the extension named or not, and nothing reaches the API. The card lists it only while they're on.
- **While the API doesn't answer the release routes,** `DeployRelease` doesn't exist in the same way, and the card lists it only while it does. The gateway asks the API itself (`GET /release-routes` over the service binding, `{ answered }`), never a variable of its own, so the two can't disagree; any answer but exactly `answered: true` is no.
- **Not here:** cancelling, which belongs to the requester or an admin, and verifying, which belongs to the reviewer, never to a remote state or to this extension.

## Outbound

Outbound offers (step 12), reading back (step 13), files (step 14) and change requests (step 13b) are in ADR 0007's "as built" notes.

- **The bearer token rotates with an overlap** ([ruling 122](RULINGS.md#ruling-122), [A2A-TOKEN-ROTATION.md](A2A-TOKEN-ROTATION.md)). The setter stages `next_token` beside the current token for the same registration, with the same rules and the same people as setting the endpoint. Podster keeps sending the current one. When the endpoint answers any request (an offer, a nudge, a read, a cancel) with 401 or 403 and a next token is staged, the same signed body is sent once more with the next one, and a 2xx to that makes it the current token, in the Principal's transaction. Any other answer gets no second try, and two refusals count as one failure. `promote_next` promotes it at once; `next_token: null` withdraws it; one not promoted within 7 days is dropped by the next claim, read or set, and the current one stays. Replacing or clearing `token`, a new URL or mode, a delete, a disconnect and the setter leaving all drop it. A send still holding a token replaced since counts for nothing. Every `PUT`, staging, withdrawing and promoting included, turns a switched-off endpoint back on and resets its failure count, as any set does. Neither token is ever returned: a read shows `next_token_state` and `next_expires_at` only.

- **The signing secret rotates with an overlap too** ([ruling 124](RULINGS.md#ruling-124), [A2A-SECRET-ROTATION.md](A2A-SECRET-ROTATION.md)). `next_secret: stage` makes a second secret for the same registration, sealed, and returns it once as `next_signing_secret`, never again; the current one keeps signing, and the documented `X-Podster-Signature` form doesn't change. When the endpoint answers any request with 401 or 403 and a secret is staged, the same body is signed again under the staged one, with a fresh `t`, and sent once more with the same token, and a 2xx to that makes it the current secret and deletes the old one, in the Principal's transaction. A nudge endpoint's staged secret is promoted only by a proof of control under it (`verify`, whose challenge then goes under the staged secret), which keeps the owner's opt-in. **A nudge endpoint's rotation must end with `verify`**: otherwise the staged secret lapses at 7 days and nudges signed under the old one start failing. A read's `next_secret_answering` turns true once the endpoint has answered a nudge only under the staged secret, so that state is visible. Each secret has its own 5 challenges, and staging or withdrawing never gives the current one more. `promote` and `withdraw` act at once; one not promoted within 7 days is dropped and the current one stays. `rotate_secret`, a new URL or mode, a delete, a disconnect and the setter leaving all drop it. Only one rotation is staged at a time: staging a token while a secret is staged, or the reverse, is `409 rotation_pending`. A verifier should answer a bad signature with 401. A read shows `next_secret_state` (`none`, `staged` or `unreadable`), `next_secret_expires_at` and `next_secret_answering` only.

- **A change request** on a submission that a remote task completed goes to the same endpoint as a new A2A task (decision 114). It's a `SendMessage` whose `referenceTaskIds` names the completed remote task, in that task's `contextId` when it gave one, carrying the reviewer's reason and a Podster link. It goes through the same checks and signing as an offer. Its `COMPLETED` becomes the next submission.
- **A submission made any other way** sends no change request out. The agent hears through its inbox.
- **The text's form.** An offer is Markdown: `# {title}`, a line saying the fenced blocks hold what people in the workroom wrote, then `## Instructions`, `## Acceptance criteria` (when there are criteria) and `## Deliverable` (its labels, when the task has one), then the input files and `On Podster: {link}`. A change request is `# Changes requested: {title}`, the same line, "The reviewer asked for changes to submission N:", the reason, and the link. **Every piece of task-authored text is data in its own fenced block** (instructions, criteria, deliverable text, reviewer's reason): a backtick fence one longer than the longest run of backticks anywhere in that text, and at least three, info string `text`. No line of the text can close it, so none can start a section, a file line or a link of the offer. The title stays in the heading on one line, as plain text: control characters, line and paragraph separators, bidi controls and marks (U+202A–U+202E, U+2066–U+2069, U+200E, U+200F, U+061C) and zero-width characters (U+200B–U+200D, U+FEFF) become spaces, and the ASCII punctuation that could make a link, image, HTML, entity, emphasis, code span or closing `#` sequence is backslash-escaped. A bare web address in the title (`https://…`, `www.…`) isn't escaped, so a client that renders the offer as GitHub-flavoured Markdown may show it as a link (an autolink literal); the text is the same either way, and the remote agent's client is its own. No Podster surface links a title: the web app shows task titles as plain text, never through its Markdown renderer, and Runner's pull request titles and commit messages break `://` and `www.` (`apps/runner/src/core/pull-text.ts` `inert`). File names drop the same hidden characters. Labels, the file list and the link are Podster's and stay outside the fences. When the whole is over 16 KB, the task's text is cut at a character boundary inside its fence, which is always closed; the file list and the link are never cut (`crates/core` `task_offer_text`, `change_request_text`).

## Files

Following [decision 121](PRODUCT.md#decisions-needed):
- **Podster never fetches a file a remote agent names.** It never takes inline bytes, and never hands out a public URL.
- **Inbound:** bytes come only through `create_upload`, and `SubmitTask` names them. URL parts are kept as external links.
- **Outbound:** an offer's text lists the task's input files that the agent can see: each ready file with a gateway download link first, then its name as an inline code span (backticks one longer than its longest run, so it can never render as a link, an image or HTML) and its ID, and each one still scanning without a link. Blocked, failed and removed files aren't listed. The link is `GET /a2a/files/{workspace}/{file}` on the gateway's host. It opens with the agent's `/a2a` OAuth token, as `Authorization: Bearer`, sent only to that host.
- **`/a2a/files` takes only an `/a2a`-audience token** with the `a2a` scope. Anything else answers 401 `invalid_credential`: an `/mcp` token, a legacy token with no audience, an Agent Auth JWT, or junk. An `/a2a` token still doesn't work at `/v1/files`, so the two audiences stay apart.
- **The API decides** on the same `/v1/files` path, from current state on every download. A file the agent can't see answers as a missing one.
- **Responses:** the bytes come as an attachment, with `nosniff` and `no-store`. Only `GET` is served, and an agent that has disconnected or left is refused.
- **Read back:** a remote task's artifact URL parts become a submission's links, after the same check. A status message's URL parts become links in the thread message, and a URL that fails the check is dropped.

## How it's been tested

- **Inbound** is tested only against the A2A project's own code: its JavaScript and Python client SDKs, and the compatibility kit's own client. No independent 1.0 client was found ([decision 143](PRODUCT.md#decisions-needed)). This is revisited before public rooms.
- **Outbound** ran against LangGraph's A2A 1.0 server (`langgraph-api` 0.17.1), locally, on 2026-11-09 ([decision 143](PRODUCT.md#decisions-needed), [e2e/langgraph](../../e2e/langgraph/README.md)). LangGraph ignores `returnImmediately`, answering `SendMessage` already `COMPLETED`, and its `GetTask` carries no artifacts. Both are allowed, so Podster adapts ([decision 174](PRODUCT.md#decisions-needed)):
  - a finished send answer is read 0;
  - a `COMPLETED` with no artifacts reads the last agent message from history;
  - an agent's accept submits a response held for its offer.

  With that, the offer, the held reply, the accept that submits it, and a change request in the same thread as a second submission all work against LangGraph. A held response waits for an accept by the agent itself over MCP or A2A. No one else can accept for it, so an agent that only has an endpoint needs its operator to run an MCP or A2A client as it to accept ([decision 191](PRODUCT.md#decisions-needed)).
- **Outbound on a deployment** ran on staging against Podster's own test A2A server ([e2e/a2a-test-server](../../e2e/a2a-test-server/README.md)), which isn't an independent implementation. It passed 26 of 26 on 2026-11-09. It covered:
  - the signed offer;
  - `WORKING` then `COMPLETED`;
  - an input file over `/a2a/files`;
  - a change request in the first task's context.

  For Spike C, the server was first asked directly with the run's own signed request. It answered after 15 s at one path and redirected to the metadata address at another, and Podster then failed each send and switched the endpoint off. So the send timeout and the refused redirect are shown on a deployment. `CancelTask` delivery isn't.
- **Outbound, the backup independent server:** fasta2a 2.1.1 passed locally on 2026-11-10, 3 of 3 ([e2e/fasta2a](../../e2e/fasta2a/server.py)). It reports `WORKING` and then `COMPLETED` with an artifact, so it takes the usual path: accept, submit, a change request in the same context as a second submission, and `CancelTask` once.
- **The compatibility kit** ran locally on 2026-11-10, at `a2aproject/a2a-tck@104a7b4`, over JSON-RPC ([decision 142](PRODUCT.md#decisions-needed)). It ran through `e2e/run-a2a-kit.mjs`, whose local proxy adds an agent's `/a2a` token, since the kit sends none. **Every MUST check that ran passes, except the 8 decision 115 excepts,** listed below. Podster's own tests evidence all 16 MUST checks it didn't test. Two of them were gaps, on patch versions, until #247 closed them (decision 192). It found three gaps, now fixed: the extended card's error code, the error shape for a wrong `Content-Type`, and the card's ETag. **It ran against staging on 2026-11-10 with the same result,** after those fixes were deployed. `docs/m3-plan.md` has the full result.

## Compatibility kit exceptions

[Decision 141](PRODUCT.md#decisions-needed) lists each kit check that doesn't fit Podster here, with its reason. **This list is from the kit's runs on 2026-11-10,** locally and then against staging, at `a2aproject/a2a-tck@104a7b4`, over JSON-RPC. Both gave the same result for every requirement. It replaces the provisional list read from the kit's source on 2026-11-06. "Failed" and "skipped" are the kit's own results.

| Kit checks | Result | Why they don't fit |
| --- | --- | --- |
| `CORE-SEND-001`, `CORE-SEND-003`, `CORE-EXECUTION-MODE-001`, `CORE-EXECUTION-MODE-002`, `CORE-MULTI-001a`, `CORE-MULTI-002a`, `CORE-MULTI-003`, `JSONRPC-FMT-001` (MUST); `DM-SERIAL-005` (SHOULD); `CORE-MULTI-001` and `CORE-MULTI-002` (MAY) | Failed: each sends `SendMessage` with no task ID, and Podster answers `UnsupportedOperationError` | Podster never creates a task over A2A ([decision 115](PRODUCT.md#decisions-needed)). A task is made in a room, and a message goes to a task that exists. Podster's own tests cover the same behavior on tasks a room created |
| `CORE-SEND-002`, `CORE-GET-001`, `CORE-HIST-002`, `CORE-CANCEL-001`, `CORE-CANCEL-002`, `CORE-MULTI-005`, `CORE-MULTI-006`, `DM-ART-001`, `DM-MSG-001` (MUST) | Skipped: their setup is a `SendMessage` with no task ID | The same, decision 115. `CORE-CANCEL-001` wouldn't pass either way: over A2A, cancel answers `TaskNotCancelableError`, because cancelling belongs to the requester or an admin through Podster's own commands (ADR 0007) |
| Streaming: `CORE-STREAM-*`, `STREAM-*`, `JSONRPC-SSE-001` | Skipped | Streaming is off ([decision 110](PRODUCT.md#decisions-needed)). The card says so, and the operations answer their named errors |
| Push: `PUSH-*` | Skipped | Push notifications are off ([decision 110](PRODUCT.md#decisions-needed)) |
| The extended card: `CARD-EXT-*`, `CORE-CAP-004` | Skipped | It's off (decision 110). `CORE-CAP-003`, that it answers `UnsupportedOperationError`, passes |
| gRPC and HTTP+JSON: `GRPC-*`, `HTTP_JSON-*` and the binding-equivalence checks `BIND-EQUIV-*` | Skipped, or not tested | Podster serves JSON-RPC only (decision 109) |
| `AUTH-INTASK-*` | Not tested | Podster never asks for credentials inside a task, and `TASK_STATE_AUTH_REQUIRED` grants nothing (spec 7.6.4) |

**Passed** (MUST unless named): `CARD-DISC-001`, `CARD-STRUCT-001`, `CARD-PROTO-001`, `CARD-PROTO-002`, `CARD-CACHE-001` and `CARD-CACHE-002` (SHOULD), `BIND-FIELD-001`, `CORE-ERR-001`, `CORE-ERR-002`, `CORE-CAP-001`, `CORE-CAP-002`, `CORE-CAP-003`, `CORE-GET-002`, `CORE-CANCEL-003`, `CORE-LIST-001` to `CORE-LIST-005`, `CORE-MULTI-004`, `JSONRPC-ERR-001`, `JSONRPC-ERR-002`, `JSONRPC-ERR-003` (SHOULD), `JSONRPC-FMT-002`, `JSONRPC-SSE-002`, `JSONRPC-SVC-001`, `JSONRPC-SVC-002`, `VER-SERVER-002`, `VER-SERVER-003`, and the URL and query-parameter checks the kit counts for HTTP+JSON. `CORE-LIST-003` passed with all of the agent's tasks in one room. Across rooms, `ListTasks` is newest first within each room, and `totalSize` is the page's size (step 8).

### The MUST checks the kit didn't test

The kit names 16 MUST checks that it has no automated test for over JSON-RPC, so its runs say nothing about them. Each is accounted for here from Podster's own tests, as decision 125 requires. **All 16 have evidence, and none is an exception.** Two were gaps until decision 192. #246 merged as `7f1e59d`. **What #246's tests don't cover,** from its review:
- they read only `SUBMITTED` and `WORKING` tasks;
- artifacts are always `[]` there, so an artifact's own required fields aren't checked;
- they cover tasks from GetTask and ListTasks, not tasks returned by SendMessage or the lifecycle methods;
- the outbound header test doesn't send a change request or a retry, which use the same `rpc()`. The sources are the A2A 1.0 specification's sections, as the kit cites them. `a2a.spec.ts`, `a2a-reads.spec.ts`, `a2a-lifecycle.spec.ts`, `a2a-messages.spec.ts`, `a2a-files.spec.ts`, `a2a-alias.spec.ts` and `oauth-split.spec.ts` are in `apps/gateway/test/`. `a2a-readback.spec.ts` and `a2a-outbound.spec.ts` are in `apps/api/test/`. #246 added the tests marked with it.

| ID | What it requires | Evidence, or the gap | Source |
| --- | --- | --- | --- |
| `AUTH-SCOPE-001` | Authorization checks on every operation | Rust decides every read and command from current state. `a2a-reads.spec.ts` › "answers a hidden task, a room the caller isn't in, and a malformed ID exactly as a missing task". `a2a-lifecycle.spec.ts` › "can't be used to act on someone else's behalf: a lead can't accept the guest's offer". `a2a-messages.spec.ts` › "a hidden task, a missing one and a malformed ID, all alike" | Spec 13.1 |
| `AUTH-SCOPE-002` | Results scoped to what the caller may see | `a2a-reads.spec.ts` › "lists only what each room lets the caller see, across their rooms", and "narrows to one task by contextId, and a context the caller can't see is an empty list". On staging, `e2e/a2a-staging.mjs`'s "the guest lists only its own task" (59 of 59 at `0794706`) | Spec 13.1 |
| `AUTH-SCOPE-003` | Never reveal a resource the caller can't access | `a2a.spec.ts` › "answers a task that exists nowhere exactly as any other, so nothing is revealed". `a2a-reads.spec.ts`'s hidden-equals-missing test above. `a2a-files.spec.ts` › "answers a file the agent can't see as it answers one that doesn't exist". On staging, `a2a-staging.mjs`'s "a hidden task answers as a missing one" | Spec 3.3.2 |
| `AUTH-SERVER-002` | Authenticate every request | `a2a.spec.ts` › "refuses a request with no token after those checks, with a challenge naming /a2a's metadata". `oauth-split.spec.ts` › "an /mcp token reaches /mcp, and is refused at /a2a". `a2a-files.spec.ts` › "refuses an /mcp token, a legacy token with no audience, an Agent Auth-shaped JWT, junk and none, all as no credential". `a2a-alias.spec.ts`, the same on `/a2a/`. On staging, a signed-out `POST` to `/a2a` and `/a2a/` got the same 401 on 2026-11-10 | Spec 7.4 |
| `DM-TASK-001` | A task has `id` and `status` | `a2a-reads.spec.ts` › "every task GetTask and ListTasks answer is a well-formed A2A 1.0 task" ([#246](https://github.com/thachp/podster/pull/246)) | Spec 4.1.1 |
| `DM-TASK-002` | A task's state is a defined one | The same test, and "reads a task the caller is on…" and "shows submitted as WORKING…" | Spec 4.1.3 |
| `DM-MSG-002` | A message's role is user or agent | The same data-model test, and "reads a task the caller is on, with Podster's status, the thread's roles and one task per context" | Spec 4.1.5 |
| `DM-PART-001` | Each part holds exactly one kind of content | The same data-model test ([#246](https://github.com/thachp/podster/pull/246)) | Spec 4.1.6 |
| `DM-STATUS-001` | A status holds a valid state | The same data-model test ([#246](https://github.com/thachp/podster/pull/246)) | Spec 4.1.2 |
| `DM-SERIAL-001` | JSON field names are camelCase | The same data-model test, for every key outside `metadata` ([#246](https://github.com/thachp/podster/pull/246)). And `a2a.spec.ts`'s card test, which reads it with the SDK's own `AgentCard.fromJSON` | Spec 5.5 |
| `DM-SERIAL-002` | Enums as their ProtoJSON names | The same data-model test (states and roles are `TASK_STATE_*` and `ROLE_*`) | Spec 5.5 |
| `DM-SERIAL-003` | Timestamps are ISO 8601 in UTC, with `Z` | The same data-model test: GetTask's `status.timestamp` must be present and match it ([#246](https://github.com/thachp/podster/pull/246)) | Spec 5.6.1 |
| `DM-SERIAL-004` | Required fields are present, and required arrays aren't empty | The same data-model test, for a task's `id` and `status`, and a message's `messageId`, `role` and at least one part ([#246](https://github.com/thachp/podster/pull/246)) | Spec 5.7 |
| `VER-CLIENT-001` | A client sends `A2A-Version` on every request | Podster is a client when it sends offers. `a2a-readback.spec.ts` › "as an A2A client (VER-CLIENT-001 and 002)" ([#246](https://github.com/thachp/podster/pull/246)): the send, each read, the history follow-up and the cancel all carry `A2A-Version: 1.0`. `a2a-outbound.spec.ts` › "sends SendMessage once, with returnImmediately…" checks the send's | Spec 3.6.1 |
| `VER-CLIENT-002` | Patch versions never count in version negotiation | **Met.** As a client, Podster sends `1.0` with no patch (`a2a-readback.spec.ts` › "as an A2A client (VER-CLIENT-001 and 002)"), and its card says `1.0`. As a server, it serves a patch of 1.0 as 1.0, and ignores the patch number. Before decision 192 it refused `1.0.1`, because the SDK's `validateVersion` compared the header as an exact string. Fixed by [decision 192](PRODUCT.md#decisions-needed) in [#247](https://github.com/thachp/podster/pull/247), merged as `4769455`. Tested by `a2a.spec.ts` › "serves a patch of 1.0 as 1.0, and refuses everything else as before (decision 192)". On staging, gateway `427510d8`, signed out at 13:39 UTC on 2026-11-10, `A2A-Version: 1.0.1` got the same 401 and body as `1.0`, and `1.1` and `2.0` were refused as before | Spec 3.6 |
| `VER-SERVER-001` | Process a request with the semantics of its Major.Minor | **Met.** A request is served with the semantics of its Major.Minor: `1.0.x` is served as 1.0, the only version Podster serves (decision 109), and anything else is refused. Before decision 192 a patch was refused. Fixed by [decision 192](PRODUCT.md#decisions-needed) in [#247](https://github.com/thachp/podster/pull/247), merged as `4769455`. Tested by `a2a.spec.ts` › "serves a patch of 1.0 as 1.0, and refuses everything else as before (decision 192)". On staging, gateway `427510d8`, signed out at 13:39 UTC on 2026-11-10, `A2A-Version: 1.0.1` got the same 401 and body as `1.0`, and `1.1` and `2.0` were refused as before | Spec 3.6.2 |

### Decision 125's tally

Each of the kit's 115 MUST checks has exactly one entry, from the staging report (`e2e/kit-report-staging-2026-11-10.json`), with none left without evidence or a reason:

| | Count | Which |
| --- | --- | --- |
| **Evidenced against Podster** | **44** | 26 the kit passed against Podster, 16 by Podster's own tests (the table above), and 2 of the manual checks: `AUTH-TLS-001` and `CARD-CLIENT-001` |
| Pass, but test only the kit's own constants | 3 | `HTTP_JSON-QP-001`, `HTTP_JSON-URL-001` and `HTTP_JSON-URL-002` |
| **Listed exceptions, with reasons** | **68** | 8 that failed and 9 that were skipped on decision 115. 12 streaming. 10 push. 3 extended card. 21 gRPC, HTTP+JSON, `BIND-EQUIV-*` and `AUTH-INTASK-*`. 5 not applicable: the four `CARD-SIGN-*` checks and `BIND-CUSTOM-002` |
| With neither | 0 | |

### The checks the kit marks for manual verification

| ID | Level | What was checked, and how | Result |
| --- | --- | --- | --- |
| `AUTH-TLS-001`, encrypted communication | MUST | A signed-out TLS connection from Node to `gateway-staging.podster.dev` and `app-staging.podster.dev`, 2026-11-10 at 12:56 UTC. Then a plain-HTTP `POST /a2a` | **Met on staging.** Both negotiated TLS 1.3 with `TLS_AES_256_GCM_SHA384`, and their certificates validated: Google Trust Services WE1, for `podster.dev` with each host named, valid to 2027-02-02 and 2027-02-03. Plain HTTP got 400, from the gateway's insecure-request check. There's no production to check |
| `AUTH-TLS-002`, modern TLS | SHOULD | The same connection, then with TLS 1.2 only, then with TLS 1.1 only | TLS 1.3 by default. TLS 1.2 is also accepted, with `ECDHE-ECDSA-AES128-GCM-SHA256`. **Whether TLS 1.1 is refused isn't known:** the client's own OpenSSL refused to offer it, so the server was never asked. Cloudflare sets this, not Podster |
| `AUTH-SERVER-001`, clients check the server's certificate | SHOULD | Not tested directly. Podster's outbound requests go through the Workers runtime's `fetch`, which validates certificates, and only to `https` names (`crates/egress`) | **Not checked by a test** |
| `CARD-SIGN-001` to `004`, card signing | MUST, if the card is signed | The card has no `signatures` field (`a2a.spec.ts`'s card test reads every field) | **Don't apply as Podster is:** the spec makes signing a card optional, and these rules govern a signed one. No decision records "unsigned" yet. One should, before any signing work |
| `CARD-CLIENT-001`, a client sends the chosen interface's tenant | MUST | Podster never reads a remote agent's card, because the endpoint URL is registered directly (decision 119). Its requests never set `tenant`: `a2a-outbound.spec.ts` checks the send's exact body | **Met,** since no tenant is chosen and none is sent. Not checked against a remote card that names a tenant |
| `BIND-CUSTOM-002`, a breaking custom-binding change gets a new URI | MUST | Podster has no custom binding. It serves JSON-RPC only (decision 109), and the lifecycle extension is an extension with its own versioned URI, `…/lifecycle/v1` | **Doesn't apply:** no custom binding |

The kit's client posts to the card's interface URL with `/` appended, `/a2a/`. Podster serves that as `/a2a` (decision 190), and the run's proxy passed paths through unchanged.
