# Managed services: build plan

Status: **Proposed** build plan for [issue #892](https://github.com/thachp/podster/issues/892), written 2026-12-04 under [decision 279](PRODUCT.md#decisions-needed). The design it builds is [MANAGED-SERVICES.md](MANAGED-SERVICES.md), which the owner accepted on 2026-12-03 ("#892 as recommended"): **D1 only, staging only behind `APP_SERVICES`, a spend ceiling of 25 USD a month first, no KV, R2 or queues.** Where this plan and the design differ, the design wins and the difference is a question below. Slice 1 is built in the PR that added this file (PR 981), slice 2 in PR 991 ([section 11](#11-slice-2-as-built)), slice 3 in PR 994 ([section 12](#12-slice-3-as-built)), slice 4's web screen, agent read and approval fix in the PR that adds [section 13](#13-slice-4-as-built), and the storage cap and the deletion and restore words in the PR that adds [section 14](#14-the-storage-cap-and-the-lifecycle-words-as-built). Nothing else is built, nothing has changed on any Cloudflare account, and `APP_SERVICES` is set in no environment.

**Built status, 2026-12-15 (verified against `origin/main`):** the cleanup window ([section 15](#15-the-cleanup-window-as-built), [PR 1107](https://github.com/thachp/podster/pull/1107)) and its web control and notice ([PR 1131](https://github.com/thachp/podster/pull/1131)) are built too. `APP_SERVICES` is still set in no `wrangler.jsonc` on `main`, and slice 5 hasn't started. MANAGED-SERVICES.md's own status line, "Nothing is built", predates all of this and carries a note saying so. The original text is kept.

## 1. What decision 279 settles, and what this plan adds

Settled, and followed here: who may change a service (the room's owner and human admins, never an agent); 3 databases per app with `STORE` counted; 500 MB a database; 200 databases across the deployment; at a cap, writes and creates refused, reads go on, nothing deleted; disconnect keeps data; delete is a separate typed confirmation; a deleted room owes its databases' deletion at once.

**The ceiling.** The owner's figure is 25 USD a month above the Workers for Platforms subscription. This plan makes it a **constant in Rust** (`podster_core::app_services::SPEND_CEILING_CENTS`, 2,500), not a setting, so no configuration can raise it, and checks it in the deployment's ledger **before any create is sent.** What the ledger can count before a database is used is what each one commits: its 500 MB cap at 0.75 USD a GB-month plus 0.10 USD a database, 48 cents rounded up. That allows 52 service databases today, well under the 200 cap. **It can't count rows written or read,** so the owner's billing alert on the second account (F-2) stays the backstop for use.

## 2. Slices

Each slice is its own PR, behind `APP_SERVICES` (exactly `true`; unset everywhere). Contract and migration PRs merge one at a time.

| # | Slice | What it holds | Needs first |
| --- | --- | --- | --- |
| 1 | **State, policy, contracts, provisioning behind the switch** (this PR) | Routes to read, add, disconnect and reconnect; `crates/policy` and `crates/core` rules; room step 103; the deployment's ledger with the ceiling; one step of making a database, reached only from a test build, against a fake Cloudflare | Nothing outside the repository |
| 2 | **Bind at upload and promote** (built, [section 11](#11-slice-2-as-built)) | Call the make step from the preview upload (preview database) and from the approved release's upload write check (production database); write `d1` bindings from the room's rows; record `release_services`; `services_version` on `Release` and `approveRelease`, and `release_services_changed`; rule 3(b) widened exactly; the rollback rule; renaming a binding (question 7) | Slice 1; F-4 and spike S before it is switched on |
| 3 | **Delete and lifecycle** (built, [section 12](#12-slice-3-as-built)) | `deleteAppService` (typed binding name, refused `service_still_bound`), the operator's delete, the confirmed delete job (two not-found reads ten minutes apart), label retirement, room deletion owing deletion, the orphan reconcile for `podster-svc-` names, the ledger's place given back on a confirmed delete. **Before deleting anything, the job settles every record still `creating` whose create was sent, by a whole list read by its name (found: recorded made, then deleted as any), and gives the ledger back the place of every record whose create was never sent** | Slice 2; D1's undelete window re-read (item 7 of the design's checklist) |
| 4 | **Storage cap and web** (web, agent read and approval fix built, [section 13](#13-slice-4-as-built); storage cap waits on spike S) | The content Worker's `app_storage_full` from the reconcile's size read (deployed only by the owner through `scripts/deploy-content`); Ship · Infrastructure in `apps/web` per the demo, within the design's section 9 corrections; `list_app_services` for agents | Slice 3; spike S's size read |
| 5 | **Security review and staging run** | An independent review of credential reach, rule 3(b), the preview split, the delete job and the caps; then the owner switches `APP_SERVICES` on for staging and SVC-01 to SVC-10 run there | The owner |

## 3. Data, routes and contracts

### Room state (step 103; slice 2's `release_services` is step 106)

| Table | One row per | Holds |
| --- | --- | --- |
| `app_service` | Service | `svc_` ID, binding name (unique in the room, the variables' pattern), kind (`d1`), `connected` or `disconnected`, who added it and when |
| `app_service_state` | Room | The set's version, which rises on every change |
| `app_service_change` | Change | When, for the 20 a rolling day |
| `app_service_resource` | Service and environment | The random name drawn before any create (`podster-svc-` and 32 hex digits), D1's ID once made, `creating`, `made` or `failed`, a failure code, when the create was sent. No foreign key, so the room's erasure keeps it |

Slice 2 adds `release_services` (step 106): the services version a release or preview was asked under, and, from its upload, the binding name, kind, service ID and D1 ID it was bound to. Never in a read.

### Deployment state

One `Principal` object named `app_services_ledger` holds a row per reserved database name with its room's ID. It answers `reserve` (refused at 200 databases or at the ceiling, in one transaction, so two rooms can't both take the last place) and `release`, which only the room holding the place can make: when no create was sent under the name (the step was held between the ledger and the create), or after D1 said in so many words that it made nothing. Slice 3 adds release after a confirmed delete.

### Routes (slice 1)

| Operation | Route | Who | Notes |
| --- | --- | --- | --- |
| `getAppServices` | `GET /v1/workspaces/{ws}/app-services` | People who aren't guests; agents with a role but a guest's | Binding names, kinds, states, each environment's database `none`, `creating`, `made` or `failed`. Never a database's name or ID |
| `addAppService` | `POST /v1/workspaces/{ws}/app-services` | Owner and human admins | `{ binding, kind: "d1", expected_version }` |
| `disconnectAppService` | `POST …/app-services/{binding}/disconnect` | Owner and human admins | `{ expected_version }`. Keeps data |
| `reconnectAppService` | `POST …/app-services/{binding}/reconnect` | Owner and human admins | `{ expected_version }` |

All four are `person_only` in `capabilities.yaml`. Agents read through the API by role, but no capability lists the read until slice 4. Each answers as an unknown route while `RELEASES` or `APP_SERVICES` is off. Ship off refuses the writes with `ship_off`, as [ruling 36](RULINGS.md#ruling-36) does for every write that changes what a release carries. Commands make no cloud call.

New codes: `service_name_invalid`, `service_name_reserved`, `service_name_taken`, `service_limit`, `service_kind_unavailable`, `service_rate_limited`, and `env_name_taken` on `setAppEnvVar` (variables and services share `env`). Events, IDs only, to the room's owner and admins who are people: `app_service.added`, `app_service.disconnected`, `app_service.reconnected`.

## 4. How a room's D1 is made, bound and promoted

1. **Add.** A person adds `ORDERS`. One transaction writes the row, raises the version, audits and records the event. No database exists yet.
2. **Preview** (slice 2). The preview upload asks the make step for the preview environment. The make step:
   1. checks `APP_SERVICES` before anything else, then the service, room, app suspension, Ship and credential;
   2. draws a random name and records it `creating`, so a lost create can be found by its name;
   3. **reserves the name in the ledger.** A refusal fails the record `service_quota_exceeded`, and nothing is sent;
   4. records the create's time, sends the create with the D1-only credential (`CONTENT_STORE_TOKEN`) and reads the answer strictly, as a store's: made records the ID; refused fails the record `service_create_failed` and gives the ledger its place back; anything else is settled by a whole list read by the name, and is never sent again.

   The preview binds `ORDERS` to its own empty database. Production data is never copied into a preview.
3. **Release** (slice 2). A release records the services version it was asked under; a change after the ask ends it `release_services_changed`. Approving runs the make step for production in the upload's write check, from the room's rows, and the upload binds `ORDERS` to the production database. Nothing is applied to a live script. A services-only change is a release of the live commit.
4. **Rollback** (slice 2). A switch to a kept script whose service has since been disconnected or deleted is refused, and the rollback uploads that commit again under the current services.

Slice 1 builds the make step and its tests against D1's stand-in. Production code reaches it from nowhere: only a test build's `/internal/test-app-service-make` calls it.

## 5. Quotas and ceiling enforcement

| Limit | Where it is enforced | Slice |
| --- | --- | --- |
| 3 databases an app, `STORE` counted, disconnected counted | `app_service_change`, in the add's transaction (`service_limit`) | 1 |
| 20 changes a rolling day | Same (`service_rate_limited`) | 1 |
| 200 databases across the deployment | The ledger, before any create (`service_quota_exceeded`) | 1 |
| **25 USD a month committed** | The ledger, before any create, at 48 cents a database (`service_quota_exceeded`) | 1 |
| 500 MB a database | The room reads each database's size from D1's metadata hourly and writes its label's key; the content Worker refuses writes (`app_storage_full`) while it is there ([section 14](#14-the-storage-cap-and-the-lifecycle-words-as-built)) | 4b, built |
| 300 writes and 20,000 code-running reads per app per 10 minutes | The content Worker, unchanged (F-1, live since 2026-12-03) | Done |

## 6. Disconnect versus delete

- **Disconnect** (slice 1): the service leaves the next release; its databases and data stay, still counted toward the 3 and held in the ledger. Reconnect binds them again.
- **Delete** (slice 3): a separate command with the binding name typed. It's refused `service_still_bound` while any live, kept, in-flight or preview script binds it. Then the delete job deletes by ID, never trusts the answer, and records gone only after two not-found reads at least ten minutes apart, then gives the ledger its place back. The owner's 2026-11-17 wording is used only once D1's undelete window is re-confirmed.
- **Settle first** (slice 3): before the deletion job deletes anything, it settles every record still `creating` whose create was sent, by a whole list read by its name, so a database whose answer was lost is found and deleted, and it gives back the ledger's place of every record whose create was never sent.
- **Room deletion** (slice 3): owes every service database's deletion at once. Slice 1 already keeps `app_service_resource` through the room's erasure so a billed database is never forgotten.

## 7. Failure states

| State | Seen as | What happens next |
| --- | --- | --- |
| `APP_SERVICES` off | Routes are unknown; make step `services_off` | Nothing outside the room is asked |
| Ledger refused | `failed` / `service_quota_exceeded` on the read | Nothing was sent. Slice 1 doesn't retry; slice 2 retries on a later upload once a place is free (question 3) |
| D1 refused | `failed` / `service_create_failed` | Place given back. Same retry question |
| Answer lost | `creating` | A whole list by name settles it later; never sent again |
| Ledger didn't answer | `creating`, nothing sent | Asked again on the next step |
| Disconnected, Ship off, room archived or deleted, app suspended, credential missing | Make step's reason code | Nothing sent |
| Release fails on a service (slice 2) | The release ends with the record's code, the earlier release keeps serving | The owner fixes the cause and asks again |

## 8. Owed from the owner

1. **F-2: the spend ceiling and billing alert on the second Cloudflare account,** at 25 USD a month above the Workers for Platforms subscription. This plan's Rust ceiling counts what databases commit; only the account's alert sees use. Needed before `APP_SERVICES` is switched on anywhere.
2. **F-4 and spike S tokens.** A token on the second account with **Account · D1 · Edit and nothing else** (no Workers KV, no Workers Scripts, no R2), and the spike's checks: three D1 bindings on one dispatch script read back; a database's size read without query access; D1's undelete window re-read; `bindings_inherit=strict` carries nothing over. The production token for this feature is then the same scope, set as `CONTENT_STORE_TOKEN` (the store's credential already, so no new secret is needed if F-4 confirms it).
3. **The switch.** `APP_SERVICES=true` on staging, only after slice 5's security review.
4. **Any change to the ceiling figure** is a code change to `SPEND_CEILING_CENTS`, the owner's.

## 9. Open questions, each with a recommended answer

1. **Is the ceiling a constant or a setting?** Recommended: a constant, as built. Raising it is a code change the owner approves; lowering it in an emergency is switching `APP_SERVICES` off, which stops every create.
2. **What does one database cost against the ceiling?** Recommended: 48 cents, its storage cap plus its monthly database fee, ignoring D1's included allowances, so the count overstates. Rows written aren't counted; the F-2 alert covers them.
3. **Should a failed create be tried again?** Recommended: not in slice 1. In slice 2, a quota failure is tried again on the next upload once the ledger has a place, and a D1 refusal is tried again on the owner's new release ask. Never on a timer.
4. **Do existing `STORE` databases count in the ledger?** Recommended: not in slice 1, which counts only service databases (stores have their own path and are bounded by rooms with code apps). Slice 3 should add stores to the ledger once the reconcile can list them by prefix, so the 200 cap is real.
5. **Should agents read services through MCP now?** Recommended: no. The API's policy lets agents with a role read names, as the design decided, but no capability lists the read until the web and the release binding exist (slice 4).
6. **Should the make step create a preview database at add time?** Recommended: no, as built. A database is made only when an upload needs one, so an added and never-used service costs nothing.
7. **Rename.** Recommended: leave renaming a binding to slice 2, where a rename must also end a waiting release; the design's `updateAppService` is split into disconnect and reconnect routes here, because the API takes no `PATCH`.
8. **Web now?** `apps/demo` has Ship · Infrastructure, but much of it is what the specs forbid (MANAGED-SERVICES.md section 9). Recommended: build the web in slice 4, once a release binds a service, so the screen shows something true.

## 10. What slice 1 verified, and what it didn't

Verified locally: `cargo fmt`, `cargo clippy` and `cargo test` for the workspace; the core and policy tests; the contracts suite; the API specs for the routes, the make step against D1's stand-in and the room's erasure; the web's event-label tests. Not verified: anything on a Cloudflare account, the full API, gateway and web suites (CI runs them), and every acceptance test, none of which counts until it runs on staging.

## 11. Slice 2 as built

Built 2026-12-05 for issue 892, behind `APP_SERVICES` (still set nowhere) and tested against D1's stand-in only. **Room step 106** (`release_services`), after P8c's step 105.

**What it does.**

- **Asked.** `requestRelease`, `rollbackRelease` and `requestPreview` record the services version (`release_services`) beside the app variables'. The job's recheck ends a release or preview `release_services_changed` once it moves (core `release::recheck`, after the variables' version). `approveRelease` takes `services_version`, required while the room has any service and exactly the one the release was asked under (`release_services_changed`, 409), as `env_version`. `listReleaseApprovals` answers `services_version` and `services_changes` (connected names the live release lacks, and the other way round; names only).
- **Made in the upload.** For a release that carries code, after its files are read and its store made and before anything is sent to the provider, each connected service's database for the release's **own environment** is made through slice 1's step (`Workspace::services_before_upload`): a preview's from preview rows, production's from production's. A static release, or a room with no connected service, asks nothing. Approving makes nothing.
- **Bound from the rows.** In the transaction just before the script is written, after the whole recheck, the room's rows bind each connected service as `{"type":"d1","name":…,"id":…}` after `STORE` and before the plain variables (`podster_core::app_store::script_bindings_with_services`); a disconnected one binds nothing; a connected one with no database made fails the release `service_not_made`. The release records what it was given.
- **Rule 3(b) widened exactly** (`podster_core::app_bindings::check_with_services`): a `d1` binding under a name other than `STORE` is the app's own only under the name and ID its own release recorded, once. Another ID under a recorded name, or a recorded ID under another name, is `service_changed`; one bound twice is `service_twice`; anything else stays foreign. A room record that can't be read makes such a binding foreign (`services_record_unreadable`, PR 991's review), so the suspension path applies. The reconcile's pre-check, which has no room record, treats a `d1` under another name as undecided, so the room decides it.
- **The rollback rule** (`podster_core::app_services::kept_services_hold`): a rollback switches back to the kept script only while every service database it was bound to is still connected under the same name to the same production database; otherwise it uploads that commit again under the current services (`rollback_services_changed`).
- **Rename** (`renameAppService`, `POST …/app-services/{binding}/rename`, `{ binding, expected_version }`), person-only: the service keeps its ID and databases; the version rises, so a waiting release ends `release_services_changed`; event `app_service.renamed`, IDs only.

**Decisions taken in slice 2, each the safer reading** (the architect's to accept):

1. **Retry (question 3).** A failed record is tried again only by a later release's or preview's upload, under the **same name** (back to `creating`, nothing sent, the ledger asked again; it takes a name once), so a retry never leaks a ledger place. Never on a timer, and a release that met the failure has already ended.
2. **`APP_SERVICES` switched off with services in the room.** No call goes out. A release whose every connected service already has its database made still binds them (as APP-ENV's rows still bind while its switch is off: no new spend); one that would need a create fails `services_off`, and the earlier release keeps serving.
3. **Holds that won't pass by waiting** (room closed, app suspended, Ship off) and failures for good (`service_quota_exceeded`, `service_create_failed`) **fail the release**; the ledger or list giving no answer, an unsettled create or a missing credential **wait**. A create is never sent twice.
4. **Ship switched off during an approved release's upload**: the make step holds, so the release fails `ship_off` rather than make a production database while Ship is off. [Ruling 32](RULINGS.md#ruling-32) lets a release already committing finish; one still uploading that needs a database doesn't.
5. **The rollback rule counts a rename** as a change (the kept script's name no longer matches), and a service added since doesn't block a switch.
6. **The approval's `services_changes`** names connected services only and doesn't know whether the release will be static, and for a rollback that would switch to the kept script it still compares the room's services now with the live release, not with what the kept script is bound to (PR 991's security review, item 1). Both wait for slice 4, with the dialog's wording.
7. **The web** gets only what keeps the existing approval dialog working: `approvalBody` sends `services_version` when the answer names it, the refusal's words, the History label for `app_service.renamed` and the failure words for `release_services_changed`. Ship · Infrastructure stays slice 4.
8. **No content Worker change** in this slice.

**What slice 2 verified, and what it didn't.** Verified locally: `cargo fmt`, `cargo clippy` and the core tests for the workspace; the contracts suite; the API specs for rename, the approval's version, the recheck, the upload's make-and-bind for production and a preview against D1's stand-in (a quota failure and its retry, a D1 refusal, the switch off), rule 3(b) through the reconcile, and the rollback rule. Not verified: anything on a Cloudflare account (three D1 bindings on one dispatch script and `bindings_inherit=strict` are spike S's), and every acceptance test, none of which counts until it runs on staging.

## 12. Slice 3 as built

Built 2026-12-05 for issue 892, behind `APP_SERVICES` (still set nowhere) and tested against D1's stand-in only, against [the lifecycle checklist](../security/lifecycle-checklist.md). **Room step 107** (`app_service_deletion`).

**What it does.**

- **Owing moves the record.** A database owed its deletion is moved from `app_service_resource` to `app_service_deletion` in the transaction that owes it, with a cause (`owner_deleted`, `operator_takedown`, `label_retired`, `room_deleted`). From then rule 3(a) never binds it and the make step never touches it, and the service's environment may get a new, empty database. The row is kept after it is gone, and through the room's erasure.
- **`deleteAppService`** (`POST …/app-services/{binding}/delete`, `{ confirm, expected_version }`), person-only, owner and human admins: the name's form, the name typed again exactly, the version, the service, then **`service_still_bound` (409)** while anything can still reach one of its databases (`service_delete::reachable`): a release whose record binds it that is queued, uploading, uncertain, live or served; one named by a host's wanted or last-written script, a flight, the kept script, a commit in flight or a preview slot; any production or preview host not confirmed; or a release record the room can't read. Then the service row goes, both environments are owed, the version rises, the change counts, audit keeps binding name and kind, and `app_service.deleted` goes to the owner and admins who are people, IDs only. Allowed in an archived room. The read gains `deletions` (service ID, environment, `deleting` or `deleted`, cause, times; never a name or ID).
- **`deleteAppServicesAsOperator`** (`POST /v1/moderation/apps/{label}/delete-services`, `{ reason }`): for the room's current label the app is suspended first in its own transaction, then every service goes and every database is owed `operator_takedown`, audited and told as Podster's act; recorded in the operators' log as `delete_services`. A retired label deletes nothing more. Behind `APP_SERVICES` too.
- **Label retirement** owes the retired environment's databases `label_retired`, as the label's store: an unpublish for good (`takedown::retire_current_label`) owes production's, a preview deleted owes the preview's. The services stay.
- **Room deletion** owes every database `room_deleted` and removes every service in the delete's transaction, so an operator's restore brings the room back with none (SVC-10, locally).
- **The job** (`Workspace::service_delete_upkeep`, from the alarm after the store's), behind `APP_SERVICES` and the D1-only credential. **It settles first:** one whole list per pass; every live record still `creating` whose create was sent is recorded made if listed; every owed record with no ID and a create sent is found by name (listed: ID recorded, then deleted as any; not listed on two whole lists ten minutes apart, the first no sooner than ten minutes after the create: gone); every owed record never sent a create is gone at once. **Only then** are records with an ID deleted, each only while `reachable` says no: delete by ID, answer never trusted, read; gone only on D1's own not-found twice at least ten minutes apart. **Then the ledger's place is given back,** and the record keeps when the ledger answered, so a lost answer is asked again. Tries that decide nothing back off from 5 s to 5 minutes and never give up. Only names and IDs the room's own record holds are acted on.
- **The orphan reconcile** treats `podster-svc-` names as Podster-named; each room's answer to the store question lists its service databases' names (made, being made, or owed and not gone), each claimed as a store's name is. One no room records is told `store_orphan` and never deleted.
- **Stores in the ledger** (question 4): the ledger keeps a `store_ledger` beside its services, and a reservation counts both against the 200 databases and the owner's ceiling (`ledger_allows_with_stores`). While `APP_SERVICES` is on, a room notes its store just before the store's create is sent and drops it when the store's deletion counts it gone (PR 994's review, item 2); the store reconcile's hourly walk notes and drops the same names again as reconciliation. A store is never refused or held by the ledger.
- **What the job holds a database for** is matched by the database's own D1 ID in each release's record, never by its service (PR 994's review, item 1), so a deleted preview's database, or a retired label's, is deleted while the same service's other database is served. Only `deleteAppService`'s pre-check matches by the service, since it deletes them all.
- **The room's erasure keeps each release's record of its bindings without the binding names** (PR 994's review, item 3): the IDs stay, so a database is still held while any host, flight, kept script or preview slot the erasure leaves in place names a release bound to it.

**Decisions taken in slice 3, each the safer reading** (the architect's to accept):

1. **Deletion moves the record** to its own table rather than marking it, so a deleted or retired database can never be bound or made again, and a retired label's service gets a new database on the next release.
2. **The job is behind `APP_SERVICES`.** With the switch off, owed databases stay owed and keep costing; nothing is asked of Cloudflare.
3. **Settle first is per pass:** one whole list, then every record without an ID, then deletes. A database found by name is deleted on the next pass.
4. **A refused create (`service_create_failed`) is still settled by the list** before it counts gone, though D1 said it made nothing.
5. **`service_still_bound` is decided by script and release, not by label,** so a disconnected service can be deleted while the app keeps serving a release without it; any unconfirmed host, or an unreadable release record, refuses.
6. **Delete is refused `ship_off`** as every service write, but allowed in an archived room, and not refused by the day's 20 changes (it still counts). *Changed by [ruling 117](RULINGS.md#ruling-117)'s addendum on F-10 (the architect, 2026-12-15):* delete is no longer refused `ship_off`. It is a removal, as [ruling 36](RULINGS.md#ruling-36) allows the others, so an existing-repository room, where Ship is locked off, can delete a service added before the lock. Who may is unchanged: the owner and human admins, as people.
7. **The operator deletes all of an app's services by label,** not one by binding name, since operators can't read binding names; a retired label deletes nothing more.
8. **Stores count in the ceiling as well as the 200 cap,** at the same 48 cents, noted at their create and dropped at their confirmed deletion. Noting is best effort: a lost answer leaves a new store uncounted until the hourly walk notes it, and a gone one counted until the walk or the next confirmed deletion drops it (fails closed). Nothing removes a label from `app_label_index`, so the walk keeps reaching a deleted room's store record; if that ever changed, the place would stay counted, which also fails closed.
9. **No words about Cloudflare's recovery window** are shown for a deleted service database: D1's undelete window isn't re-read (spike S). Cloudflare's limits page (read 2026-12-05) lists Time Travel at 30 days on Workers Paid and says nothing about deleted databases.
10. **Kept idempotency answers are not cleared** by a delete (checklist item 2): an add after a delete is a new key, and a replayed key replays its own cycle's answer.
11. **No event for automatic owing** (label retired, room deleted): audit only, `app_service.delete_owed`, as Podster.

**What slice 3 verified, and what it didn't.** Verified locally: `cargo fmt`, `cargo clippy` and the core tests; the contracts suite; the API specs for the delete command and its refusals, the job against D1's stand-in (settle first, never-sent places, two reads ten minutes apart, holding while reachable, the ledger given back), the operator's delete, label retirement through every unpublish trigger, room deletion, the reconcile question's names and stores in the ledger. Not verified: anything on a Cloudflare account, D1's undelete window, the reconcile's whole walk with service names against the stand-in, and every acceptance test (SVC-06, SVC-10), none of which counts until it runs on staging.

## 13. Slice 4 as built

Built 2026-12-05 for issue 892, behind `APP_SERVICES` (still set nowhere). **No room step:** nothing new is stored. The demo's screens came first, in PR 1015 (`apps/demo`'s Ship › Infrastructure, within the design's section 9).

**What it does.**

- **Ship › Infrastructure** in `apps/web`, as PR 1015's demo: the design's lead line ("Services are added by the room's owner or admins here. Changes reach customers with the next release."), the room's connected databases drawn dashed beside the store in the app's diagram (owner and admins, who read `getRoomApp`), and a **Databases** table: binding name, connected or disconnected, the live site's and the previews' database (Not made yet, Being made, Ready, or Failed with its reason), and who added it and when, by name only where the page already knows it. The owner and admins add (binding name, checked as the room checks it, and refused at the app's 3 before anything is sent), rename, disconnect (confirmed), reconnect and delete (the binding name typed exactly, sent as `confirm`). In an archived room only Delete is offered. Members read it; guests and public-claim participants are told only that people and member agents see it; while release or `APP_SERVICES` is off it says databases aren't available. Never a database's name, ID, tables, rows or row counts, and no words about getting deleted data back (slice 3, decision 9).
- **`list_app_services`** for agents: the gateway lists it, as an MCP tool, only while the API's `/release-routes` answers `app_services: true` (release and `APP_SERVICES` both on), as `list_app_env`. It reaches `getAppServices` only. By the architect's ruling on PR 1018, `podster_policy::app_services::app_services_view` now answers people `Full` and agents with a role but a guest's `Names`: binding names, kinds, states, each environment's database state, the set's version and limits, and no service ID, person, time or deletions, as the design's section 3 matrix says. A guest or public-claim agent is still refused. No capability reaches any other managed-services operation, which `packages/contracts/check.mjs` now checks.
- **The approval dialog** (owed from slice 2, decision 6): `listReleaseApprovals` adds `services_switch`. For a rollback that, by the room's rows now, switches back to the kept script (`release_rollback::switch_target`, the same rule the job's start uses), `services_changes` compares what that kept script's own release recorded it was bound to (the release the script is named after: for a rollback to a release that was itself a rollback that switched back, the release it switched to, since the switch recorded nothing; the job's services check reads the same record) with the live release, not the room's services now; anything else compares the room's connected services, as before. `services_changes` also has `repointed` (the review of PR 1018, item 1): names both sides bind but to a different database, compared by D1's ID inside the room, so a rename swap such as ORDERS and CARTS isn't hidden behind unchanged names; only names leave the room. The web says it in the card and the dialog: "Databases: this release connects …; disconnects …" or, for the switch, "Databases: going back connects …, to bind what that release had. If Podster has to upload it again, it binds today's databases instead."

**Decisions taken in slice 4, each the safer reading** (the architect's to accept):

1. **The storage cap (`app_storage_full`) isn't built.** It needs spike S's size read without query access, which hasn't run, and a content Worker deploy that only the owner makes. It stays slice 4's, owed, and blocks switching `APP_SERVICES` on as before. *Built status, 2026-12-22:* built since, in PR 1079 ([section 14](#14-the-storage-cap-and-the-lifecycle-words-as-built); `crates/core/src/app_storage.rs`, `apps/api/src/workspace/service_size.rs`).
2. **An agent's read is narrower than a person's,** by the architect's ruling on PR 1018: names, kinds and states only. The contract's `AppServices` and `AppService` require only what both shapes carry.
3. **"Being deleted" is a count,** not the demo's "ORDERS's databases are being deleted": the read keeps no binding name for a deleted service (slice 3's erasure rule), so the web can't name it.
4. **The approval's `services_changes` for a rollback** is decided by the room's rows when the list is read. The job decides again at its start and at the switch; if it uploads again it binds today's databases, which the words say.
5. **The diagram draws connected databases dashed,** as what the next release binds, since `getRoomApp` doesn't say which databases the live release has; the caption says so.

**What slice 4 verified, and what it didn't.** Verified locally: `cargo fmt`, `cargo clippy` and `cargo test` for the workspace; the contracts suite; the API's full suite with the new rollback dialog spec; the gateway's typecheck and full suite with the listing spec; the web's typecheck and full suite with the new section, approval and Ship page tests; e2e's `m6-staging-selftest` and `run-local` (AC-03); the test-timing and fake-ID checks. Not verified: anything on a Cloudflare account, the screen in a real browser or at phone width (CI's browser and a11y jobs run it), and every acceptance test, none of which counts until it runs on staging with `APP_SERVICES` on.

## 14. The storage cap and the lifecycle words, as built

Built 2026-12-08 for issue 892, behind `APP_SERVICES` (still set nowhere), against D1's and the serve entries' stand-ins only. **Room step 117** (`0117_app_storage_cap.sql`: `app_service_size`, `app_storage_flag`). It follows spike S (PR 1065) and the architect's [ruling 88](RULINGS.md#ruling-88).

**What it does.**

- **Sizes, read server-side** (`workspace/service_size.rs`, `podster_core::app_storage`): from the room's alarm, after the deletion job, each made service database the room records is read hourly by its ID, `GET …/d1/database/<id>`, with `CONTENT_STORE_TOKEN` (D1 Edit alone, [ruling 88](RULINGS.md#ruling-88)). Only `file_size` is taken; no query is ever sent and no row read. A read that decides nothing keeps the last size and is tried again sooner (5 s doubling to 5 minutes); D1's own not-found forgets it. **A cap that can't be read is told** (the review of PR 1079): a read D1 answers `401` or `403`, as a token without D1's permission is told, or a pass with no D1 credential the API may use, files the operators' finding `storage_cap_unread` about the setting `CONTENT_STORE_TOKEN`, by its name (`refused` or `missing` in its detail), on a database's first failed try and about hourly after, with the log line `size_read_refused`. Otherwise nothing is full, so the cap would never apply and nothing would say so.
- **Which labels are full:** the current production label while any production service database's, or that label's `STORE`'s, last size is at 500,000,000 bytes, and the current preview slot's label likewise. Disconnected databases count (they may still be bound by the live release). Every other label the room wrote a key for wants it gone: a database deleted or shrunk, a label retired, a preview deleted, the room deleted.
- **The key** `_full:<label>`, holding `full`, in the serve entries' namespace, with the routing token, written and deleted until the provider confirms either. `app_storage_flag` is kept through the room's erasure until the key is gone.
- **The content Worker** (`apps/content`): before a write to a host with code is counted, it reads its label's key (cached 30 s, as entries are). Present with `full`: `507 app_storage_full`; unreadable or holding anything else: `503 app_storage_unknown` (fails closed). Never counted, never sent to the app. Nothing is deleted. *Changed 2026-12-15 by ruling 117 (F-1 of the [managed services security review](../security/managed-services-review.md)):* a code-running read (`GET` or `HEAD` to a host with code) is refused the same way, before the read-dispatch cap counts it, because the app's code can write while it handles a read; reads no longer go on at the storage cap. A static host's files still serve. **Deploys only through `scripts/deploy-content`, by the owner.**
- **Reads:** people see each database's `storage` (`bytes`, `read_at`, `full`) and `limits.database_bytes`, and, since PR 1088's demo asked for it, `store`: the current production label's `STORE` and the current preview slot's, each its size the same way or `null`; an agent's read is unchanged (names, kinds, states), with no `store`.
- **The words** (lifecycle checklist item 7): spike S re-read D1's undelete window as 7 days, so each owed service database in `deletions` carries the owner's 2026-11-17 `DATA_DELETED_NOTICE` once nothing can reach it and the deletion can run (the D1 credential configured, as `store_delete`'s answer requires); otherwise `SERVICE_DELETE_OWED_NOTICE` says it is owed, that no new release can read it (PR 1088's demo; "nothing new" overstated it, since a live release may still bind it), and that it runs once managed services are available. An operator's `restoreWorkspace` answer gains `notice`, the architect's [ruling 90](RULINGS.md#ruling-90) wording (`ROOM_RESTORED_WITHOUT_APP_DATA`); null for a room that never had one. A restore never cancels an owed deletion.
- **Orphan keys:** the serve reconcile asks the label's room whether it holds a `_full:` key and tells one no room holds as `storage_key_orphan`, never removing it.

**Decisions taken, each the safer reading** (the architect's to accept):

1. **`STORE` is held to the same cap** (PR 1079's review): decision 279 counts it as one of the app's databases, and its size is read the same way, by its ID and the same credential. A store owed its deletion isn't sized.
2. **A cap is per environment, by label,** not per database: one full database refuses all of that label's writes, since the content Worker can't tell which database a write touches.
3. **Never read counts as not full;** a read that fails keeps the last size, so a full app stays full through an outage of D1's API.
4. **Off means no provider call:** with `APP_SERVICES` off a key already written stays, refusing writes, until the switch is on again.
5. **An unexpected value in the key refuses** (`app_storage_unknown`) rather than serving.
6. **No new event:** reaching the cap is shown on the read and logged by code; a notice to the owner can follow with the web.

**Owed.** The web's Ship · Infrastructure doesn't yet show storage or the notices (a demo screen first). The content Worker deploy is the owner's. `CONTENT_STORE_TOKEN` on staging must be the spike's D1-Edit-only scope ([ruling 88](RULINGS.md#ruling-88)), already a secret; no new secret.

**Built status, 2026-12-15 (verified against `origin/main`):** the web part of this is done: Ship › Infrastructure, and the Ship-off page, show each environment's storage and full-database note in `apps/web/app/(shell)/w/[id]/ship/cleanup-notice.tsx` ([PR 1131](https://github.com/thachp/podster/pull/1131), after the demo's PR 1111), as "The web control, as built" in section 15 says. The rest of this item isn't checked here. The original text is kept.

**What it verified, and what it didn't.** Verified locally: `cargo fmt`, `cargo clippy` and the core tests; the contracts suite; the API specs `app-store` (with the new size cases), `app-services`, `workroom-delete` and `room-erase`; the content Worker's typecheck and tests. Not verified: anything on a Cloudflare account, the full suites (CI runs them), and SVC-09 and SVC-10, which count only on staging.

## 15. The cleanup window, as built

Built 2026-12-10 for issue 892, after the architect's ruling 93 and the design in [MANAGED-SERVICES.md section 6](MANAGED-SERVICES.md#a-full-database-the-owners-cleanup-window-proposed-the-architects-ruling-93-of-2026-12-10). It's behind `APP_SERVICES` (still set nowhere) and was tested against D1's and the serve entries' stand-ins only. The design's four questions are built as recommended, which is the architect's to accept: the owner and human admins, allowed while Ship is off, 30 minutes, once a day per environment (an amendment to ruling 99: a new preview slot's label doesn't reset the day), and the preview too. **Room step 122** (`0122_app_storage_cleanup.sql`: `app_storage_cleanup`), after PR 1100's step 121.

**What it does.**

- **Core** (`podster_core::app_storage`): `decide_cleanup(full, last, last_person_start, by_operator, now)` runs these checks in order. A window already open is answered as it is and isn't extended. A label that isn't full is refused `storage_not_full`. A person's start less than 24 hours after the last start a person made on that environment, on any of its labels, is refused `storage_cleanup_too_soon`, with `retry_after`. A clock set back reads as too soon, never as open. `CleanupWindow::open_at` runs from the start up to the end. `cleanup_forgotten` decides when a row may go. `CLEANUP_WINDOW_MS` and `CLEANUP_EVERY_MS` are Rust constants.
- **The room** (`workspace/storage_cleanup.rs`): `POST /v1/workspaces/{ws}/app-storage/{production|preview}/cleanup` (`startStorageCleanup`, person_only) takes `{}`.
  - Checks run in this order: who, by the room's rows; an archived room (`workspace_archived`, the command's own check, `command_guard`); the body; the caller's own record (`authorize_app_service_change`, owner or human admin whose place holds); the app suspended (`app_suspended`); then core on the environment's current label (a window already open answered as it is, `storage_not_full`, then `storage_cleanup_too_soon`). So when all three hold at once, archived is answered before suspended, and suspended before too soon; `app-services-size.cases.ts` pins it. Ship off doesn't refuse it.
  - A new window writes its row, an audit entry and the event `app.storage_cleanup_started` in one transaction. The event's reason is the environment, it goes to the owner and human admins, and it never carries a label or a database.
  - It answers the people's services read, which gains `cleanup: { production, preview }`. Each side is `{ started_at, ends_at, open, next_start_at }` or `null`, people only, and never in an agent's read.
- **The size job** (`workspace/service_size.rs`): `wanted` drops a label whose window is open, so the job deletes the key with its usual confirmation and backoff. `next_due` wakes the room at a window's end. At the end, the environment's databases and the label's `STORE` are made due and read again in that same pass, before the key is decided. Still full, the key comes back; shrunk, it stays away. A row the daily rule no longer needs is deleted. The end is logged as `storage_cleanup_ended`, with no event.
- **Operators**: `POST /v1/moderation/apps/{label}/storage-cleanup` (`startStorageCleanupAsOperator`, `{ reason }`) runs the same command as Podster, on the room's current production or preview label. It isn't counted against the owner's day and doesn't move their next start. It's recorded in the operators' log as `storage_cleanup`.
- **Erasure:** `app_storage_cleanup` holds who started a window, so it is in `service_size::ERASED`.

**Decisions taken** (the architect's to accept):

1. **"Held" isn't checked apart.** A held app serves nothing, so a window changes nothing there. Only an operator's suspension refuses (`app_suspended`).
2. **The answer is the services read**, as every services command answers. The operators' answer is the window alone, by label.
3. **One row per label, the day counted per environment**: an operator's window replaces the row's times but keeps the last start a person made, and the daily rule reads the latest such start across the environment's labels, so a new preview slot doesn't reset it. Earlier labels' rows are kept until a day after their last start.
4. **A missing size read at the end keeps the last size**, so a window whose re-read fails ends with the key back (fail closed).

**Owed.** The web control and notice wait for the demo screen, since apps/demo is the UI source of truth and its notice still sends the owner to operators. The independent security review slice 5 owes covers this too. Nothing ran on staging.

**Security review, 2026-12-15:** the independent review slice 5 owes is [docs/security/managed-services-review.md](../security/managed-services-review.md), read at `fadec0ed`: no High finding; one Medium (the storage cap refuses only write requests, so 500 MB and the ceiling built on it don't hold), four Low and five Info, for the architect and the owner to rule on before `APP_SERVICES` goes on. The staging run is still owed.

**Built status, 2026-12-15 (verified against `origin/main`):** the web control and notice are built ([PR 1131](https://github.com/thachp/podster/pull/1131), `cleanup-notice.tsx`, described just below). The independent security review and any staging run are still owed. The original text is kept.

**The web control, as built** (2026-12-12, after the demo's PR 1111). Ship › Infrastructure, and the Ship-off page for the owner and admins, show each environment's full-database note from the people's services read the page already makes (`store`, each database's `storage` and `cleanup`), so no read is added. The owner and human admins (those the release configuration answers) get "Open a 30-minute cleanup window", a confirm, then the open window with its end time; members see the note or the open window with no control; a refused read shows none of it, and with `APP_SERVICES` off the route answers as missing, so nothing shows. An open window stays shown until its end even once the database has shrunk. Too soon comes from the read's `next_start_at`, or, where the current label keeps no window (a new preview slot), from the refusal's `details.retry_after`. Archived, `app_suspended` and too soon replace the control in that order; other refusals say what they mean and that nothing changed. As the demo says, there is no countdown: the window shows its end time.


## 16. Slice 5: the security review's fixes (ruling 117)

**2026-12-15, [ruling 117](RULINGS.md#ruling-117), on [the security review](../security/managed-services-review.md).** F-1 to F-5 are fixed. F-1 is in the content Worker (PR 1273, deployed only by the owner through `scripts/deploy-content`): while a label's storage key is there, its code-running reads are refused too. F-2, F-4 and F-5 are in the API, and F-3 is in the runbooks:

- **F-2:** the ledger reserves nothing (`stores_uncounted`) until a whole store walk, which the reconcile saw begin and in which every room answered and every store was noted, marks it `stores_counted`. Meanwhile the room's make answers `service_ledger_unready` and waits. Stores are noted whether or not `APP_SERVICES` is on.
- **F-4:** rule 3(b) judges a script against its release's records only when that release is the room's, under the script's label, in the namespace's environment. Otherwise it uses empty records.
- **F-5:** each deletion job reads the ID's description first, and sends the delete only if D1 names it exactly as recorded. On any other description it stops, counts the try and logs it, and never deletes.
- **F-3:** `APP_SERVICES` off isn't a stop on spend. The emergency path is an operator's suspension of each app ([MANAGED-SERVICES.md section 6](MANAGED-SERVICES.md#6-quotas-and-caps), [docs/staging.md](../staging.md#switching-release-off-for-the-deployment)).

F-6 to F-10 are accepted or follow-ups, as ruling 117 lists. **Still owed before `APP_SERVICES` goes on:** the owner's deploy of the content Worker; the full-storage notice's "Reads go on", which changes in the demo and then the web; F-7; and the staging run, SVC-01 to SVC-10.

**F-6 and F-7 closed, 2026-12-22 ([PR 1333](https://github.com/thachp/podster/pull/1333)).** Nothing was switched on, and `APP_SERVICES` is still unset.

- **F-6:** `app_stores.rs` refuses a store token equal to `CUSTOM_HOSTNAME_TOKEN` or `CONTENT_VERSIONS_TOKEN`, as it already refused one equal to the scripts or routing token. This matches `worker_versions.rs`, which refuses the same pair from its side. A reused or unreadable token leaves the API with no store provider, as before, and the room's make holds `store_provider_missing`. An unset token is no conflict, and staging doesn't set the versions token yet. `docs/staging.md` says the store token must differ from all four. `app-store.spec.ts` now fails if `OTHER_TOKENS` loses one of the four names, or if a file other than `app_stores.rs` and `worker_versions.rs` names `CONTENT_STORE_TOKEN`. It also has a tripwire for a D1 `/query` or `/raw` path, or a new `format!` URL, written plainly in `app_stores.rs`. That's a tripwire, not a guarantee: a path built by concatenation, a raw string or `concat!` gets past it. The code doesn't show that staging's two tokens differ, and no secret was read. They're documented with different permissions on different scopes (D1 Edit on the account; SSL and Certificates Edit on one zone), and the version check already refuses its own token equal to the hostname token.
- **F-7:** this was already met before the binding. The recheck's label rule (`release_commit::label_live`) runs in the upload's first transaction and again just before the write. A production release needs the room's current label, which `app_label`'s CHECK keeps a production label. A preview needs a live preview label. So a release whose environment and label kind disagree fails `release_label_retired` before anything is read, made or sent. That covers a preview release whose `release_environment` row is missing, which reads as production. `store_environment_matches` in the write check stays behind it as defence in depth, and while that rule holds it can't be reached. `app-store-make.cases.ts` covers three cases, each failing `release_label_retired` with no store, service database, upload session or script: a preview release whose environment row is missing, a preview release under the production label, and, for the write check alone, an environment row the test's before-check hook deletes after the files were sent.

**Still owed before `APP_SERVICES` goes on:** the owner's deploy of the content Worker; the full-storage notice's "Reads go on", which changes in the demo and then the web; and the staging run, SVC-01 to SVC-10.
