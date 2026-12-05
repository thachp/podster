# Managed services: build plan

Status: **Proposed** build plan for [issue #892](https://github.com/thachp/podster/issues/892), written 2026-12-04 under [decision 279](PRODUCT.md#decisions-needed). The design it builds is [MANAGED-SERVICES.md](MANAGED-SERVICES.md), which the owner accepted on 2026-12-03 ("#892 as recommended"): **D1 only, staging only behind `APP_SERVICES`, a spend ceiling of 25 USD a month first, no KV, R2 or queues.** Where this plan and the design differ, the design wins and the difference is a question below. Slice 1 is built in the PR that adds this file. Nothing else is built, nothing has changed on any Cloudflare account, and `APP_SERVICES` is set in no environment.

## 1. What decision 279 settles, and what this plan adds

Settled, and followed here: who may change a service (the room's owner and human admins, never an agent); 3 databases per app with `STORE` counted; 500 MB a database; 200 databases across the deployment; at a cap, writes and creates refused, reads go on, nothing deleted; disconnect keeps data; delete is a separate typed confirmation; a deleted room owes its databases' deletion at once.

**The ceiling.** The owner's figure is 25 USD a month above the Workers for Platforms subscription. This plan makes it a **constant in Rust** (`podster_core::app_services::SPEND_CEILING_CENTS`, 2,500), not a setting, so no configuration can raise it, and checks it in the deployment's ledger **before any create is sent.** What the ledger can count before a database is used is what each one commits: its 500 MB cap at 0.75 USD a GB-month plus 0.10 USD a database, 48 cents rounded up. That allows 52 service databases today, well under the 200 cap. **It can't count rows written or read,** so the owner's billing alert on the second account (F-2) stays the backstop for use.

## 2. Slices

Each slice is its own PR, behind `APP_SERVICES` (exactly `true`; unset everywhere). Contract and migration PRs merge one at a time.

| # | Slice | What it holds | Needs first |
| --- | --- | --- | --- |
| 1 | **State, policy, contracts, provisioning behind the switch** (this PR) | Routes to read, add, disconnect and reconnect; `crates/policy` and `crates/core` rules; room step 101; the deployment's ledger with the ceiling; one step of making a database, reached only from a test build, against a fake Cloudflare | Nothing outside the repository |
| 2 | **Bind at upload and promote** | Call the make step from the preview upload (preview database) and from the approved release's upload write check (production database); write `d1` bindings from the room's rows; record `release_services`; `services_version` on `Release` and `approveRelease`, and `release_services_changed`; rule 3(b) widened exactly; the rollback rule | Slice 1; F-4 and spike S |
| 3 | **Delete and lifecycle** | `deleteAppService` (typed binding name, refused `service_still_bound`), the operator's delete, the confirmed delete job (two not-found reads ten minutes apart), label retirement, room deletion owing deletion, the orphan reconcile for `podster-svc-` names, the ledger's place given back on a confirmed delete. **Before deleting anything, the job settles every record still `creating` whose create was sent, by a whole list read by its name (found: recorded made, then deleted as any), and gives the ledger back the place of every record whose create was never sent** | Slice 2; D1's undelete window re-read (item 7 of the design's checklist) |
| 4 | **Storage cap and web** | The content Worker's `app_storage_full` from the reconcile's size read (deployed only by the owner through `scripts/deploy-content`); Ship · Infrastructure in `apps/web` per the demo, within the design's section 9 corrections; `list_app_services` for agents | Slice 3; spike S's size read |
| 5 | **Security review and staging run** | An independent review of credential reach, rule 3(b), the preview split, the delete job and the caps; then the owner switches `APP_SERVICES` on for staging and SVC-01 to SVC-10 run there | The owner |

## 3. Data, routes and contracts

### Room state (step 101; renumbers if another room step merges first)

| Table | One row per | Holds |
| --- | --- | --- |
| `app_service` | Service | `svc_` ID, binding name (unique in the room, the variables' pattern), kind (`d1`), `connected` or `disconnected`, who added it and when |
| `app_service_state` | Room | The set's version, which rises on every change |
| `app_service_change` | Change | When, for the 20 a rolling day |
| `app_service_resource` | Service and environment | The random name drawn before any create (`podster-svc-` and 32 hex digits), D1's ID once made, `creating`, `made` or `failed`, a failure code, when the create was sent. No foreign key, so the room's erasure keeps it |

Slice 2 adds `release_services` (binding, kind and resource ID per release, never in a read).

### Deployment state

One `Principal` object named `app_services_ledger` holds a row per reserved database name with its room's ID. It answers `reserve` (refused at 200 databases or at the ceiling, in one transaction, so two rooms can't both take the last place) and `release`, which only the room holding the place can make: when no create was sent under the name (the step was held between the ledger and the create), or after D1 said in so many words that it made nothing. Slice 3 adds release after a confirmed delete.

### Routes (slice 1)

| Operation | Route | Who | Notes |
| --- | --- | --- | --- |
| `getAppServices` | `GET /v1/workspaces/{ws}/app-services` | People who aren't guests; agents with a role but a guest's | Binding names, kinds, states, each environment's database `none`, `creating`, `made` or `failed`. Never a database's name or ID |
| `addAppService` | `POST /v1/workspaces/{ws}/app-services` | Owner and human admins | `{ binding, kind: "d1", expected_version }` |
| `disconnectAppService` | `POST …/app-services/{binding}/disconnect` | Owner and human admins | `{ expected_version }`. Keeps data |
| `reconnectAppService` | `POST …/app-services/{binding}/reconnect` | Owner and human admins | `{ expected_version }` |

All four are `person_only` in `capabilities.yaml`. Agents read through the API by role, but no capability lists the read until slice 4. Each answers as an unknown route while `RELEASES` or `APP_SERVICES` is off. Ship off refuses the writes with `ship_off`, as ruling 36 does for every write that changes what a release carries. Commands make no cloud call.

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
| 500 MB a database | The content Worker refuses writes (`app_storage_full`) from the reconcile's metadata read | 4 |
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
