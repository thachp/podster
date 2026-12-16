# Managed app services

Status: **accepted by the owner on 2026-12-03,** in the words "#892 as recommended", to all five recommendations in [section 11](#11-questions-for-the-owner). It is [decision 279](PRODUCT.md#decisions-needed). Written the same day for [issue #892](https://github.com/thachp/podster/issues/892), under the architect's ruling that #892 gets a design doc and owner questions first. **Nothing is built,** and nothing has changed on any account.

**Built status, 2026-12-15 (verified against `origin/main`):** "Nothing is built" no longer holds. Slices 1 to 4, the storage cap and the cleanup window are built, as [the build plan](MANAGED-SERVICES-BUILD.md) records ([PR 981](https://github.com/thachp/podster/pull/981), [PR 991](https://github.com/thachp/podster/pull/991), [PR 994](https://github.com/thachp/podster/pull/994), [PR 1018](https://github.com/thachp/podster/pull/1018), [PR 1079](https://github.com/thachp/podster/pull/1079), [PR 1107](https://github.com/thachp/podster/pull/1107), [PR 1131](https://github.com/thachp/podster/pull/1131)). All of it sits behind `APP_SERVICES`, which no `wrangler.jsonc` on `main` sets, so it is off on staging and in production. Slice 5, the security review and the staging run, hasn't happened, and every acceptance test is still unrun. [Ruling 88](RULINGS.md#ruling-88) records a D1-Edit-only token held as a staging secret on the API Worker; this note claims nothing else about any account. The original text is kept.

**What the decision settles:** D1 only, staging only behind `APP_SERVICES`; who may provision (section 3); the release-bound flow and disconnect versus delete (section 4); the binding check widened exactly (section 5); who pays and the caps the questions named (sections 6 and 7); and the lifecycle (section 8). **What stays open, and is marked so below:** the facts this design couldn't verify (section 12); spike S and slice 0's F-1, F-2 and F-4, which come before any build; the owner's spend ceiling figure; and the engineering sketches (routes, storage, codes, and the figures not named in a question), which are the architect's, reviewable, and settled in each PR's review, as APP-ENV's are. Every acceptance test is still unrun.

**What it does.** Let a workroom's owner or human admins add a managed service, such as a database, to the room's published app from Ship · Infrastructure. Podster makes the resource in the second Cloudflare account and binds it to the app's scripts at upload. A person makes each change, and it reaches customers only through the approved release flow.

**What it doesn't redesign.** Environment variables and secrets are [App environment variables and secrets](APP-ENV.md), [decision 277](PRODUCT.md#decisions-needed), already accepted. The issue's "secrets" item is built from that design, not from this one. This doc reuses APP-ENV's rules (who, names, versions, release binding, previews) wherever they fit and says where it differs.

## Contents

1. [What stands today](#1-what-stands-today)
2. [Which services, and why or why not each](#2-which-services-and-why-or-why-not-each)
3. [Who may do what](#3-who-may-do-what)
4. [How a service reaches an app](#4-how-a-service-reaches-an-app)
5. [Per-room isolation and the binding check](#5-per-room-isolation-and-the-binding-check)
6. [Quotas and caps](#6-quotas-and-caps)
7. [Cost and billing exposure](#7-cost-and-billing-exposure)
8. [Lifecycle](#8-lifecycle)
9. [What the demo shows that the specs forbid](#9-what-the-demo-shows-that-the-specs-forbid)
10. [Slice plan](#10-slice-plan)
11. [Questions for the owner](#11-questions-for-the-owner)
12. [What this design checked, and what it didn't](#12-what-this-design-checked-and-what-it-didnt)

## 1. What stands today

Read from `main` at `e425490f` and the specs:

- **Apps are Workers in the second account** ([decision 219](PRODUCT.md#decisions-needed), [ADR 0010's revision](../adr/0010-revision-apps-are-workers.md)). Each release is its own script in an untrusted dispatch namespace on `podster.site`. Each dispatch has CPU and subrequest limits, and every `fetch` goes to the outbound Worker, which refuses it.
- **Every app with code may already have one managed service: its store.** [Decision 220](PRODUCT.md#decisions-needed) (1) and (6), and the architect's store ruling of 2026-11-16 ([M6 plan](../m6-plan.md#store-spike-results-2026-11-16)), give each app one D1 database. Podster makes it in the second account under a random name (`podster-store-<32 hex>`). The room records its kind and ID, and the database is bound as `STORE` (`crates/core/src/app_store.rs`). The manifest's `store` field may name only a kind, never an ID. **This doc generalizes that one store. It doesn't replace it.**
- **Rule 3(a): bindings come only from the room's record.** The upload writes an app's bindings from the room's own rows, never from a release's files.
- **Rule 3(b): the binding check after upload.** The reconcile reads each app script's bindings. It allows nothing, or exactly `STORE` with the room's recorded ID, plus the plain variables a release recorded (decision 277, `check_with_env`). It treats anything else as foreign, including a KV namespace, another D1 database, a Durable Object or a `secret_text` binding. A foreign binding suspends the app, within a ceiling (`crates/core/src/app_bindings.rs`).
- **Two credentials.** Script uploads use Workers Scripts Edit alone. A separate D1-Edit-only credential makes and deletes stores. Store ruling item 1 notes that a KV Edit token reaches every KV namespace in the account, including the serve entries' namespace. **Still owed before production** ([M6 plan](../m6-plan.md)): F-4, a repeat on the second account with a token that has D1 Edit and nothing else.
- **The write cap.** 300 write requests per app per 10 minutes (the owner's figure, 2026-11-16), counted by the content Worker's per-app Durable Object. **F-1** (an app's code can write to its store while it handles a `GET`, and the write cap doesn't count those writes; [M6 security review](../security/m6-review.md), T13) **is fixed by option A, the owner's choice of 2026-12-03:** a per-app read-dispatch cap of 20,000 code-running `GET` or `HEAD` requests per 10 minutes (section 6). **F-2:** no spend ceiling is recorded on the second account.
- **Deleting app data.** `deleteAppData` (the room's owner or an admin, as a person) and `deleteAppDataAsOperator` exist. A deletion runs only once nothing can reach the store (`app_still_served`, 409). The job confirms the database is gone with two reads of D1's own not-found, at least ten minutes apart. The owner's wording of 2026-11-17 says: "Your app’s data is deleted now, and nothing can read it. Cloudflare keeps a recoverable copy for up to 7 days; after that it’s gone for good."
- **Room deletion** ([decision 276](PRODUCT.md#decisions-needed)) retires the app's label in the delete's own transaction. The store's deletion is then owed at once, as `deleteAppData` owes it (`apps/api/src/workspace/room_delete.rs`). The room's other content can be restored for 7 days. The app's data doesn't come back.
- **[Decision 267](PRODUCT.md#decisions-needed)** defers Infrastructure's bindings and resources: "**Podster never reads an app's database for row counts.**" `getRoomApp` shows the owner and human admins whether the app is static or has code, whether a store is bound and its state, and the hosts. It never shows the repository's Worker configuration, a store's name or ID, a provider, a row count or a binding's internals ([ACCESS-CONTROL.md](ACCESS-CONTROL.md)).
- **[Decision 220](PRODUCT.md#decisions-needed)'s code refuses repository configuration.** A release with code that carries a `wrangler` file, or manifest keys such as `vars`, `secrets` or bindings, is refused (`CONFIG_FILE_NAMES`, `CONFIG_KEYS` in `crates/core/src/app_code.rs`).
- **APP-ENV § 11:** "No new billed resource ... there is no new KV, D1 or store." It also rejected a separate store product as "a new billed resource and binding kind". **#892 is the step APP-ENV chose not to take.** Decision 279 takes it, for D1 only. That's why this is the owner's call.
- **ADR 0010's revision, stage 4,** lists "a database (D1), files (R2)" as "each on its own case", each "a new billed resource with its own caps, its own deletion at a takedown, and its own place in the reconcile". It offers **no Durable Objects**, because a `fetch` from a Durable Object gets past the outbound Worker and an alarm is a second way in without a request.
- **Who pays.** [Decision 11](PRODUCT.md#decisions-needed): "Podster's isolated platform with budget caps first". Early pilots are free. The owner's $100 a month covers the OpenAI and Claude APIs, not app resources.
- **Ship optional** (#891, the architect's ruling of 2026-12-03): while Ship is off, new release, preview and deploy requests get 409 `ship_off`, and nothing is unpublished.

## 2. Which services, and why or why not each

The issue lists a database, KV, R2, queues and secrets.

| Service | Decided (decision 279) | Why |
| --- | --- | --- |
| **Database (D1)** | **First, and only D1 in the first build.** One or two extra databases per app, beside `STORE` ([section 6](#6-quotas-and-caps)) | The whole path exists for `STORE`: a D1-only credential, create with a lost-answer settle, binding from the room's record, the check after upload, the confirmed delete job, the orphan reconcile, and the owner's deletion wording. A second database reuses all of it. D1 is the [ADR's](../adr/0010-revision-apps-are-workers.md#what-the-templates-say-people-will-want) most-wanted binding after the build path ("an app on a SQL database") |
| **Key-value (KV)** | **Not now.** Only after a spike shows a token held to the app's namespaces | Store ruling item 1: a token with KV Edit reaches every KV namespace in the account, **including the serve entries' namespace**, and whoever writes serve entries decides what every host serves. Podster can't make KV namespaces safely until a token can be held to some namespaces and not others, or the serve entries move out of that account's KV. A D1 table does a demo's job ("sessions") at some cost in latency |
| **File storage (R2)** | **Later, with its own design** | Each bucket is a new resource with its own token question (bucket-scoped tokens weren't read for this). Two more reasons. Writes are bounded by the content Worker's 64 KiB body cap, so an app can't take uploads worth storing anyway until that rule changes. And an app that stores files and serves them for free egress is the abuse path most likely to draw reports naming Podster: malware, phishing kits, unlicensed media. That needs [UPLOAD-POLICY.md](UPLOAD-POLICY.md)-style scanning thought, not a binding |
| **Queues** | **Not now** | A producer is useless without a consumer, and a consumer is another way for code to run without a request, which the ADR refuses for Durable Objects. **Not read:** whether a dispatch-namespace script can be a consumer, and whether a consumer's `fetch` goes through the dispatch's outbound Worker. The outbound Worker is set on the dispatch binding, so a consumer invocation may bypass it. Until a spike shows it doesn't, queues could reopen outbound access |
| **Secrets** | **APP-ENV, decision 277** | Already accepted: sealed in the room's DO, written as `secret_text` at upload, never shown. Not redesigned here |
| **Durable Objects** | **Never, for now** | ADR 0010's revision, section 6: they get past the outbound Worker and run on alarms |
| **Outside sites** | **Not here** | Outbound access is the ADR's stage 4, (b) "a short list of hosts for each room", and the owner's. The demo's "Outside site" row isn't a managed service |

**So the first build is "Databases", D1 only** (decision 279, questions 1 and 4). Each later kind is its own design, its own spike and its own owner yes. None rides on this one.

## 3. Who may do what

**Decided by the owner on 2026-12-03** (decision 279, question 1).

As APP-ENV § 3. A service is release configuration, so [decision 215](PRODUCT.md#decisions-needed) applies: the room's owner and its admins, as people, never an agent.

| Action | Owner and human admins | Member people | Agents with a role | Guests, public-claim participants | Operators |
| --- | --- | --- | --- | --- | --- |
| Add, rename binding, disconnect, reconnect | Yes | No | **Never** | No | No |
| Delete a service's data | Yes, as a person, still in their organization (as `deleteAppData`) | No | **Never** | No | Yes, through the operators' route, beside a suspension |
| List binding names, kinds and states | Yes | Yes | Yes | No | Yes, counts and states |
| See a resource's name, ID or provider | **No one** in the product (decision 267) | | | | Operators' route only, for takedown |
| Read a service's contents, row counts included | **No one, ever** | | | | |
| Ask for a service | (they add it) | Later | Later, as APP-ENV's Q4: a kind, a binding name and one line of why; it grants nothing | No | No |

- **Agents never provision.** No capability reaches a write command, and `crates/policy` refuses an agent whatever role is stored for it. A coding agent needs the binding name (`env.ORDERS`) and never the resource. One read capability, `list_app_services`, answers names, kinds and states.
- **Names never appear on a public room's public surface.**
- **Organization admins' oversight** ([decision 7](PRODUCT.md#decisions-needed)) grants nothing here. A service belongs to the room.
- **Existing-repository rooms** keep Ship off and locked (#891). With Ship off, service changes are refused `ship_off` too, except `deleteAppService`, a removal ([ruling 117](RULINGS.md#ruling-117)'s addendum on F-10). Nothing already provisioned is deleted unless the owner or an admin deletes it.

## 4. How a service reaches an app

**People ask for a service, and the release job makes it.** This follows the path `STORE` takes today.

1. **Add.** An owner or admin picks a kind (Database) and a binding name. Names follow APP-ENV § 2's pattern and reserved list. Names are unique across the room's variables, secrets, services and `STORE`, because they all share `env`. The command commits a `wanted` service row, raises the room's **services version**, and records an event, an audit entry, an outbox entry and an idempotency record in one transaction (CQRS, as every room command). **No cloud call happens here.**
2. **Preview first.** The next preview finds a wanted service with no preview resource. It makes one in the preview environment, as M8 gives previews their own store, and binds it. This is the issue's "changes tested in preview". A preview's resource starts empty. **Production data is never copied into a preview,** since a preview runs code that no one has approved for customers ([decision 250](PRODUCT.md#decisions-needed)).
3. **Release.** A release records the services version it was asked under, and the approval names it. The approval dialog shows the difference from the live release, by binding name and kind: added, disconnected or renamed. A change after the ask ends the release `release_services_changed`, as `release_env_changed` does in APP-ENV § 5. Approving a release creates any production resource it needs, in the upload's write check, from the room's row, as `STORE` is created today, and binds it. **Nothing is ever applied to a live script.**
4. **Schema is the app's own.** Podster runs no migrations and reads no migration files, since those would be repository configuration (decision 220) and a build step. An app creates its own tables at run time, as the todo app's `STORE` does. Podster never queries a service.
5. **Value-only releases.** A services-only change is a release of the live commit under the new version, as APP-ENV's value-only release is. It counts against the room's 20 asks a day.

**Rollback.** A switch rollback to the kept script brings back that script's bindings. That's safe as long as the resource still exists. **If a service bound in the kept script has been disconnected or its deletion owed since, the switch is refused,** and the rollback becomes a new upload of that commit under the current services, as APP-ENV refuses a switch after a secret was replaced. A rollback still meets data the newer release wrote. The ADR says so for `STORE` already.

**Disconnect is not delete.** Disconnecting removes the binding from the next release and keeps the resource and its data. The service shows "disconnected, data kept", still counts against the room's cap, and can be reconnected under the same or another binding name. Deleting is a separate command with a typed confirmation ([section 8](#8-lifecycle)).

**Clear failures.** Each refusal has its own code and words: `service_name_invalid`, `service_name_taken`, `service_limit` (409), `service_kind_unavailable` (a kind not offered), `services_off` (the deployment switch), `ship_off`, `service_still_bound` (delete while reachable), `service_create_failed` (the release fails at its stage with that code and the earlier release keeps serving), `service_quota_exceeded` (the deployment-wide ceiling), `version_conflict`, `not_allowed`.

## 5. Per-room isolation and the binding check

**Decided by the owner on 2026-12-03** (decision 279, question 3), only after F-4's repeat and F-1's fix, with an independent security review before staging.

**Isolation.**

- **One resource per service per environment.** It's never shared between rooms, apps, labels or environments, and never reused after deletion. Each gets a random name, `podster-svc-<32 hex>`, that says nothing about the room. As with `STORE`, the room records a kind and an ID and looks a name up only to settle a create whose answer was lost.
- **A preview resource is separate from production's,** made by the preview's own path from preview rows only, the same type-level split as APP-ENV § 6.
- **Only Podster's D1-only credential makes and deletes them** (store ruling item 2). The upload credential stays Workers Scripts Edit alone. **F-4's repeat on the second account must pass before this is built,** because a credential that makes databases mustn't be able to write serve entries.
- **Nobody outside Podster's operators has access to the second account.** Room owners don't get a Cloudflare dashboard, and the product never sends them to one ([section 9](#9-what-the-demo-shows-that-the-specs-forbid)).

**The binding check, widened exactly, as decision 277 widened it for variables.**

- **Rule 3(a), unchanged in kind:** the upload writes each `d1` binding from the room's service rows for that environment. A release's files can't name, add or rename one.
- **Each release records** its services by binding name, kind and resource ID (`release_services`). IDs stay internal and are never in a read.
- **Rule 3(b) allows exactly** `STORE` with its recorded ID, plus the recorded variables, plus each recorded service by name, type and ID. A `d1` binding under a recorded name with another ID is foreign (`ServiceChanged`). So is a recorded ID under another name, a name bound twice, or any kind not offered, such as KV, R2, a queue or a Durable Object. The result is the same finding and the same suspension ceiling as today. **Another room's database bound to this app is the exact case rule 3(b) exists for.** The store spike saw that Workers Scripts Edit can bind any database in the account, and Cloudflare checks only that it exists.
- **The orphan reconcile** lists D1 databases named with either prefix and reports any no room claims, as it does for stores.

## 6. Quotas and caps

**Decided by the owner on 2026-12-03** (decision 279, questions 1 and 2): 3 databases per app with `STORE` counted, 500 MB per database, 200 databases across the deployment, and refusing writes and creates at a cap while reads go on and nothing is deleted. The 20 changes a day is the architect's figure, reviewable. All are held as settings, with no default where the money is the owner's (as `WriteCap::new` takes both its figures from the caller). **Still the owner's to set:** the spend ceiling's figure on the second account (F-2).

| Cap | Value | Why |
| --- | --- | --- |
| Databases per app, `STORE` included | 3 | Enough for a split such as orders plus audit. Keeps the binding check's list short |
| Disconnected services | Count toward the 3 | A disconnected database still costs storage |
| Service changes per room | 20 a day | Each change leads to a release anyway, and creates are cloud calls |
| Storage per database | 500 MB, read from D1's own database metadata, never from a query | Bounds storage cost. Past it, the content Worker refuses every request that would run the app's code, its writes and its code-running reads (`507 app_storage_full`), because the code can write while it handles a read (ruling 117 (the architect, 2026-12-15, F-1 of the [managed services security review](../security/managed-services-review.md))). A code app's own static assets come through the same dispatch, so they're refused with it; a static host's files still serve |
| Databases per deployment | 200 across all rooms (decided 2026-12-03, decision 279) | Keeps far inside the account's included count, so a burst of rooms can't spend. At the ceiling, `service_quota_exceeded` and nothing is created |
| Write requests per app | 300 per 10 minutes, unchanged, across all of the app's services | The existing counter |
| Code-running reads per app | 20,000 `GET` or `HEAD` requests that reach the app's code per 10 minutes (F-1, option A, the owner's choice of 2026-12-03; raised the same day from 3,000, because a code app's own static assets count too; about 1,000 page views per 10 minutes) | Bounds the store writes an app makes while handling reads, which the write cap doesn't count. Counted by the write counter's class in a second object for each app, before the app is asked. Over it, `429 read_budget_spent` with a `Retry-After`; a cap that can't be read, `503 read_budget_unknown`. A static host's files are never counted and still serve; a code app's own static assets go through the same dispatch, so they are counted. Its two settings, `READ_BUDGET_READS` and `READ_BUDGET_WINDOW_MS`, have no default |
| A spend ceiling on the second account | The owner's (F-2) | The only real stop on cost if a cap has a hole |

**What happens at a cap:** new writes or creates are refused with a code, reads go on, and nothing is deleted. Owners and admins see why on Ship. Two caps are exceptions. Past the read-dispatch cap, reads that would run the app's code are refused for the rest of the window, its own assets among them, while static hosts still serve. **At the storage cap, the app's code stops altogether** (ruling 117 (the architect, 2026-12-15, F-1 of the [managed services security review](../security/managed-services-review.md))): its reads are refused as its writes are, `507 app_storage_full`, until its size is back under the cap or a cleanup window is open, again while static hosts still serve. Decision 279's "reads go on" stays true of every other cap; without this, an app at 500 MB could go on growing through writes made while it handles `GET`s, and neither the cap nor the ceiling's 48 cents a database would bound anything.

**What the read-dispatch cap bounds, and what it doesn't.** It bounds requests, not rows. D1 allows 1,000 queries per Worker invocation on Workers Paid, but a `db.batch()` call counts as one query however many statements it holds, and one statement can write many rows within D1's 30-second query limit ([D1 limits](https://developers.cloudflare.com/d1/platform/limits/), read on 2026-12-03; the page doesn't say whether Workers for Platforms user Workers get the same figure, so that is unverified). So D1's per-invocation limit does **not** bound the writes one request can make. The 50 CPU ms per dispatch limits how much work an app can do to build its statements, but not D1's I/O time. The per-request row count therefore stays unbounded by Podster's caps; F-2's spend ceiling is the backstop, and **option C** (reading rows written per database from D1 analytics on the reconcile and suspending an app past a budget) may come later if pilots show it's needed. It needs an Analytics-Read token and a figure, both the owner's.

**Visitors can spend it, and lock the app's code out.** Anyone can send reads, so a visitor who sends enough of them spends an app's read cap, and every code-running read is then refused, `429`, until the window ends. That is the trade option A makes: a bounded bill instead of an app that always answers. The content zone's rate limit, 300 requests per 10 seconds per IP, slows one visitor: at most 30 reads a second, so one IP needs about 11 minutes to spend 20,000, longer than the 10-minute window. Several IPs together still can. Three things make the budget easier to spend than the figure suggests:

- **Asset requests count.** A code app's own static assets reach it through the same dispatch, and the content Worker can't tell them from its code, so every image, script and stylesheet a page loads counts. That's why the figure is 20,000: about 1,000 page views per 10 minutes.
- **One budget per app across its production hosts.** The count is by the app's label, so its default host and its custom hostnames, and each release in turn, share one budget. A preview has its own label (the [M8 preview plan](../m8-preview-plan.md)), so its own budget and its own store, and doesn't spend production's.
- **The window is fixed, not sliding.** Windows are aligned to the clock, so up to about twice the cap can pass in a burst that straddles a boundary: 20,000 at the end of one window and 20,000 at the start of the next.

**Switching `APP_SERVICES` off is not a stop on spend** ([ruling 117](RULINGS.md#ruling-117), F-3 of the [security review](../security/managed-services-review.md)). Off means no provider call. A release whose services are all made still binds them, and every bound database keeps serving and taking writes. The size job stops, so no database newly past 500 MB gets its key, and each key stays as it was last written. Owed deletions wait, and keep costing. **The emergency stop is an operator's suspension of each app** (`POST /v1/moderation/apps/{label}/suspend`, or `deleteAppServicesAsOperator` to delete its databases as well), or the stop for the whole content domain; [docs/staging.md](../staging.md#switching-release-off-for-the-deployment) has the steps. Rulings 67 and 70 chose "off means zero provider calls"; this is what that leaves running.

**Before the stores are counted, nothing is reserved, and one room can hold that up** ([ruling 117](RULINGS.md#ruling-117), F-2, and its addendum). The ledger reserves no service database until one whole walk of the store reconcile has noted every room's store and the ledger has taken each pass's list of D1's `podster-store-` names. A reservation then counts the stores the rooms record and the stores D1 lists together, each name once, so an orphan store no room records counts against the deployment cap and the owner's ceiling too. One room that never answers the walk keeps the first counted walk from completing, so every reservation answers `stores_uncounted` and every make waits, `service_ledger_unready`. That fails closed, and it's the intended trade: nothing is made, sent or failed meanwhile. Operators see it as `store_walk_unwhole`, by the label, from the third such walk in a row. They fix the room's cause, never the ledger's record. The steps are in [docs/staging.md](../staging.md#switching-release-off-for-the-deployment).

**The later answers:** option C, reading rows written per database from D1 analytics and suspending an app past a budget, and a per-visitor limit inside the cap, so one visitor or a few can't spend an app's whole budget. Neither is built, and both are the owner's to call for.

### A full database: the owner's cleanup window (**Proposed**, the architect's [ruling 93](RULINGS.md#ruling-93) of 2026-12-10)

**Why it is needed.** At 500 MB the content Worker refuses every write to the label's hosts, `507 app_storage_full`, whichever database the write would touch, because it can't tell which one a request reaches (built in PR 1079). An app's own deletes are writes, so it can't make room itself; deleting the database is refused `service_still_bound` while a release binds it, and a `STORE` can't be deleted apart from the app. Until this is built the notice says so and sends the owner to Podster's operators, who can lift the hold ([ruling 93](RULINGS.md#ruling-93)'s interim). [Ruling 93](RULINGS.md#ruling-93) asks for a designed owner remedy before `APP_SERVICES` goes on. **Everything below is Proposed, for the architect's review.** The server side is built behind `APP_SERVICES` (still set nowhere), taking each question's recommendation, and [MANAGED-SERVICES-BUILD.md section 15](MANAGED-SERVICES-BUILD.md#15-the-cleanup-window-as-built) says what was built and what differs. The web waits for its demo screen.

**What it is.** The owner starts a **cleanup window** on one full environment of the app (production's label or the current preview slot's). For its length the room stops wanting that label's storage-cap key, so the key is deleted and the app's writes are counted and served as before; the app's own code can then delete rows. When the window ends the room reads that environment's sizes again at once and wants the key again if any database is still at the cap. Nothing else changes: no database is deleted, nothing is published, and every other cap stands (300 writes and 20,000 code-running reads per 10 minutes).

| Rule | Proposed | Why |
| --- | --- | --- |
| Who | The room's owner or a human admin, **as a person** whose place still holds (`authorize_app_service_change`, the same people who add and delete services). Never an agent, whatever its role or grant | It lifts a cost cap; agent text never becomes that authority |
| When | Only while that environment's label is full (the room wants its key). Otherwise 409 `storage_not_full`. Refused while `APP_SERVICES` is off (`services_off`: off means no provider call, so the key couldn't be removed), in an archived room (`workspace_archived`), while the app is suspended or held, and in a deleted room (404) | Nothing to clean in a room that isn't full; nothing runs in the others |
| Ship off | **Allowed** | It publishes nothing, and Ship off would otherwise leave a full app with no way out. The architect's to confirm against [ruling 36](RULINGS.md#ruling-36) |
| Length | **30 minutes**, a Rust constant, ending at a fixed time recorded at the start | Long enough for a cleanup script, short enough that the cap's breach is small |
| How often | **Once a day per environment** (production or the preview; an amendment to [ruling 99](RULINGS.md#ruling-99) after PR 1107's security review, since deleting a preview and asking for a new one draws a fresh label): a person's new window is refused 409 `storage_cleanup_too_soon`, with `details.retry_after`, until 24 hours after the last one a person started on that environment, on whichever of its labels. An operator's window (below) doesn't count against it | [Ruling 93](RULINGS.md#ruling-93)'s "at most once a day" |
| Ending early | None in the first build: the window ends at its time | One fewer state; the key returns within the read's own pass anyway |
| Recorded | One transaction writes the window's row, an audit entry and the room event `app.storage_cleanup_started`, IDs only (the environment, never the label or a database's name), to the owner and human admins; its History label in `event-labels.ts` in the same PR. The window's end is logged by code, with no event | [Ruling 93](RULINGS.md#ruling-93): "recorded with an event" |
| Idempotent | Keyed: the same key answers the first answer; a second start inside a window answers the running window without extending it | No double window from a retry |

**What it lets through, and the bound.** During the window the app's code runs again, its reads as well as its writes, and it can write anything, not only deletes: the content Worker can't tell them apart. The breach is bounded by the window (30 minutes), by the write cap (at most 900 counted writes in it) and the read-dispatch cap (at most 60,000 code-running reads in it, each of which may write; the review's F-1), by once a day, and by F-2's spend alert; D1's own per-database limit is the hard stop. Since the size is read hourly, a database can also grow for up to about an hour past the cap before its key is written. A database may end a window bigger than it began. That is the trade the ruling accepts for a remedy the owner can use alone. If pilots abuse it, the answer is a shorter window or operator-only, not a cleverer filter.

**How it reaches the content Worker.** The window only changes what the room wants (`service_size::wanted` skips a label inside a running window), so the existing key job deletes the key and writes it back, confirmed by the provider each way, with its backoff. The content Worker caches the key 30 seconds, so a window takes effect, and ends, within about a minute of its times. The words say "about a minute".

**Operators.** [Ruling 93](RULINGS.md#ruling-93)'s interim, an operator opening the same window, becomes the same command through the operators' route, recorded as Podster (decision 158, the operator named only in the operators' record), not counted against the owner's daily one.

**State (room migration, next free step).** `app_storage_cleanup`: the label, the environment, `started_at`, `ends_at`, `started_by` (a person ID, or `podster`), one row per label, kept 24 hours after it started for the daily rule, then deleted by the size job. Emptied by the room's erasure (it holds a person ID), so it goes in `service_size::ERASED`. A label retired, a preview deleted or the room deleted ends its window at once: the label wants no key then anyway.

**Pure decision (`podster_core::app_storage`).** `decide_cleanup(full, running, last_started_at, now) -> Result<Window, CleanupRefusal>` and `in_window(window, now)`, both tested for the boundaries (the 24-hour edge, a clock set back, a window already running).

**What the owner sees.** The demo's "storage is full" notice gains, for the owner and admins only, "Open a 30-minute cleanup window": a confirm that says writes come back for 30 minutes so the app can delete data, that the cap returns after it, that this can be done once a day, and that changes reach the site within about a minute; then the window's end time. Members see that a window is open, with no control. **The demo screen comes first** (apps/demo is the UI source of truth), then the build.

**Build order, each its own PR:** demo screen → contract (`startStorageCleanup`, `POST /v1/workspaces/{ws}/app-storage/{environment}/cleanup`, person_only; the operators' twin; the read's `cleanup` field; codes `storage_not_full`, `storage_cleanup_too_soon`) and the room migration, merged alone → core → server and the event label → web. Then the independent security review that slice 5 already owes, with this in scope. **Not small enough to build beside this design:** it needs a migration, a contract, a new event and a demo screen.

**Questions for the architect.** (1) Owner and human admins, or the owner alone? Recommended: both, as every other services change. (2) Allowed while Ship is off? Recommended: yes. (3) 30 minutes and once a day per label? Recommended: yes. (4) Should a cleanup window also be offered for the preview's label? Recommended: yes, the same rules, its own daily count.

## 7. Cost and billing exposure

**Decided by the owner on 2026-12-03** (decision 279, question 2): every managed service is **a new billed resource on the second Cloudflare account, paid by Podster.** Room owners don't pay during free pilots, and no price is quoted. Before any build, the owner sets a monthly spend ceiling and a billing alert on the second account (F-2); $25 a month above the Workers for Platforms subscription was the example, and the figure is still the owner's to set. Cloudflare's published prices on a paid plan, read on 2026-12-03:

| Kind | Included each month | Past that | Source |
| --- | --- | --- | --- |
| D1 | 25 billion rows read, 50 million rows written, 5 GB stored, 100,000 databases | $0.001 a million rows read, $1.00 a million rows written, $0.75 a GB-month, $0.10 a database a month | [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) |
| KV (for comparison) | 10M reads, 1M writes, 1 GB | $0.50 a million reads, $5 a million writes, $0.50 a GB-month | [the ADR's cost table](../adr/0010-revision-apps-are-workers.md#what-stage-1-can-cost) |
| R2 (for comparison) | 10 GB, 1M Class A, 10M Class B, free egress | $0.015 a GB-month, $4.50 and $0.36 a million operations | [R2 pricing](https://developers.cloudflare.com/r2/pricing/) |
| Queues (for comparison) | 1 million operations (about 3 a message) | $0.40 a million | [Queues pricing](https://developers.cloudflare.com/queues/platform/pricing/) |

**How much exposure, for D1.**

- **Storage:** 3 databases × 500 MB per app is 1.5 GB per app. Ten full apps are 15 GB, about $7.50 a month past the included 5 GB. The deployment ceiling bounds the worst case. That holds only because the storage cap stops all of an app's code, its reads included (ruling 117 (the architect, 2026-12-15, F-1 of the [managed services security review](../security/managed-services-review.md))); and it is a bound with slack, not exact: sizes are read hourly, and a cleanup window lets the code run for 30 minutes, so a database can end a window, or an hour, somewhat past 500 MB.
- **Writes:** at the cap, one app takes about 1.3 million write requests a month (300 per 10 minutes), plus about 86 million code-running reads (20,000 per 10 minutes), each of which may write. If each request writes 10 rows, write requests alone are 13 million rows. About four such apps use up the included 50 million, and each further app costs about $13 a month. **F-1's fix bounds requests, not rows,** so the per-request row count still isn't bounded (section 6).
- **Reads:** 25 billion rows a month included. A full-table scan on every `GET` from a busy app could still reach it, and no read cap exists (F-2's note).
- **Database count:** 200 is far inside the included 100,000, so it costs nothing apart.

**Said plainly:** F-1 is fixed by a per-app request cap on reads as well as writes, but the rows each request writes are bounded only by D1's per-request limits. With F-2 open, the owner's spend ceiling is still the real stop. That's why section 10 keeps F-2 before any build.

## 8. Lifecycle

**Decided by the owner on 2026-12-03** (decision 279, question 5). The deletion wording applies to a service database only once D1's 7-day undelete window is re-confirmed (item 7 below).

Built and reviewed against [the lifecycle checklist](../security/lifecycle-checklist.md).

| Event | Services |
| --- | --- |
| **Disconnect** | The binding leaves the next release. The resource and data are kept and still counted. Reconnect is allowed |
| **Delete a service's data** (`deleteAppService`, owner or admin as a person, the binding name typed exactly; or an operator) | Refused `service_still_bound` (409) while any live, kept, in-flight or preview script is bound to it, using the same "nothing can reach it" test as `deleteAppData`. Then deletion is owed and runs through the existing delete job: delete by ID, never trust the delete's answer, and record gone only after two not-found reads at least ten minutes apart. The row stays as `deleted` with IDs only |
| **Unpublish for good** (the label retired, [decision 204](PRODUCT.md#decisions-needed) and the 2026-11-23 ruling) | Every service of the label is owed deletion with `label_retired`, exactly as `STORE` is |
| **Operator suspension** | Data kept, nothing served, so nothing reads it. An operator may delete with `deleteAppServiceAsOperator`, which suspends first, as `deleteAppDataAsOperator` does |
| **Ship switched off** (#891) | Nothing deleted. Changes refused `ship_off`, except deleting a service, a removal that stays allowed ([ruling 117](RULINGS.md#ruling-117)'s addendum on F-10) |
| **Room archived** | Kept. Nothing uploads. Delete still allowed (it only takes away) |
| **Room deleted** ([decision 276](PRODUCT.md#decisions-needed)) | As `STORE` today: the label is retired in the delete's transaction, so each service's deletion is owed at once. **An operator's 7-day restore brings the room back without its app data,** and the restore notice says so. The service rows, with IDs only, are erased with the room's other content after 7 days (`room_delete::erase_if_due`) |
| **Organization deleted** ([decision 278](PRODUCT.md#decisions-needed)) | Refused while rooms remain, so nothing cascades |
| **Preview deleted** | Its preview resources are owed deletion. Production's are untouched |

**The checklist, item by item:**

1. **Every entry point sees the new state.** Routes, `list_app_services`, the release and preview jobs, the delete job, the reconcile, operator routes and `getRoomApp`. A deleted room answers 404 `workspace_not_found` everywhere. A create is refused at its source in an archived, deleted, suspended or Ship-off room, inside the command's own transaction and again at the upload's recheck.
2. **Kept answers belong to one cycle.** Delete and reconnect clear the kept idempotency answers they'd otherwise replay.
3. **Slots are returned by whoever took them.** The deployment ceiling is a counted reservation. A create that fails or gets no answer returns its slot only if it took it, and an owed slot is a durable row.
4. **Operators act as Podster** in room events and audit.
5. **Locks hold on every path.** Release and preview uploads assert the services version and that no deletion is owed, as `store_delete_owed` does.
6. **Failures back off,** from 1 s to 5 min, as the room's alarm does.
7. **The words are true for where the data lives.** The 2026-11-17 wording ("a recoverable copy for up to 7 days") was written for a deleted D1 database. It applies to a deleted service database only if D1's undelete window is still 7 days when this is built, which has to be re-read and cited then. D1 Time Travel keeps 30 days on Workers Paid, but that's within a live database, not after deletion. Any later kind (R2, KV) needs its own words checked against its own documentation. The wording lives once, in core, with the contract check.
8. **Type-the-name dialogs.** Compare against the binding name as shown, and send it as stored.
9. **Test-only hooks never ship.** They exist only under `failpoints`.
10. **Stacked PRs** are retargeted to `main` before the final push.

## 9. What the demo shows that the specs forbid

`apps/demo` is the UI source of truth, but not for authority, data or security. Its Ship · Infrastructure tab (`infraTab()` in `apps/demo/index.html`) shows these, and the specs win. Each is a design question for the demo, not a build item:

| The demo shows | The spec | What the web shows instead |
| --- | --- | --- |
| "This comes from `wrangler.jsonc` in the repository. To change it, an agent edits the code in a pull request", and **View wrangler.jsonc** | Decision 220: a release with code that carries a `wrangler` file is refused, and nothing in a repository becomes configuration. Decision 215: people, not agents, configure | "Services are added by the room's owner or admins here. Changes reach customers with the next release." No link to a repository file |
| "`orders-db` has 3 tables: `orders` · 214 rows, ..." | Decision 267: "Podster never reads an app's database for row counts" | Storage used, from D1's own metadata, read server-side with D1 Edit (no narrower token exists, spike S; the architect's [ruling 88](RULINGS.md#ruling-88)), and no tables or rows |
| "Use Cloudflare's dashboard for that" | Room owners have no access to the second account, which is Podster's | Nothing. Exporting data is a later question |
| Resource names `orders-db`, `sessions`, `receipts`, `notify-ready` | Names are random and never shown (decision 267, ACCESS-CONTROL `getRoomApp`) | The binding name and an optional label the owner types, as data |
| KV `SESSIONS`, R2 `RECEIPTS`, Queue `NOTIFY_READY` | Not offered ([section 2](#2-which-services-and-why-or-why-not-each)) | Database only |
| "Outside site · Reaches `api.texting.example`" | Outbound is refused. Allowed hosts are the ADR's stage 4 and the owner's | Nothing |
| "Last changed in #22", "Planned in #15" | Services are changed by a person's command, not by a task's merge | "Added by <person>, <date>" and the release that first carried it |

The demo's diagram (a Worker with lines to its bindings) and its "What it uses" table fit this design once filled from `getRoomApp` and `getAppServices`.

## 10. Slice plan

**Build plan (2026-12-04, Proposed):** [MANAGED-SERVICES-BUILD.md](MANAGED-SERVICES-BUILD.md) regroups the slices below for building, with the owner's 25 USD a month enforced in Rust before any create. Its slice 1 (contracts, state, policy, and the make step behind `APP_SERVICES`, tested against a fake Cloudflare), slice 2 (the make step called from a release's and a preview's upload, `d1` bindings from the room's rows, `release_services`, `services_version` on approval, rule 3(b) widened, the rollback rule and renaming) and slice 3 (`deleteAppService`, the operator's delete, the deletion job that settles first, label retirement and room deletion owing deletion, the orphan reconcile for `podster-svc-` names, and stores counted in the ledger) are built, tested against a fake Cloudflare only; `APP_SERVICES` is set nowhere, so no upload reaches the make step on any deployment.

**The owner answered [section 11](#11-questions-for-the-owner) on 2026-12-03 (decision 279). Nothing starts before slice 0 and spike S,** whose spike and tokens are still owed. Meanwhile, APP-ENV's secrets slice can be built, since it needs no new resource. Each slice below is its own PR, staging only, behind a new deployment switch `APP_SERVICES`, exactly `true` on staging alone. Contract and migration PRs merge one at a time.

| # | Slice | Needs |
| --- | --- | --- |
| 0 | **Owed first:** ~~F-1~~ **fixed by option A on 2026-12-03** (a per-app read-dispatch cap of 20,000 code-running reads per 10 minutes in the content Worker, raised from 3,000 the same day because a code app's own static assets count too; about 1,000 page views per 10 minutes, live once the owner deploys it through `scripts/deploy-content`; option C, D1 analytics, may come later), F-2 (the owner's spend ceiling and billing alert on the second account), F-4 (the D1-Edit-only token repeat on the second account) | The owner, for F-2 and F-4's tokens |
| 1 | **Spike S** on the second account, with tokens the owner makes: bind three D1 databases to one dispatch script and read the bindings back; read a database's size from its metadata with a token that can't query it; re-read D1's undelete window; confirm `bindings_inherit=strict` carries nothing over | A cloud action, the owner's |
| 2 | **Contracts:** `getAppServices`, `addAppService`, `updateAppService` (rename, disconnect, reconnect), `deleteAppService`, the operator's delete, `services_version` on `Release` and `approveRelease`, the `list_app_services` capability, events and codes | Merges alone |
| 3 | **Core and policy:** `crates/policy` `authorize_app_services`, and `crates/core` `app_services` (names shared with `app_env`, caps, versions, the rollback rule, binding JSON from rows, rule 3(b) widened) | Pure, tested |
| 4 | **Room:** a forward-only `Workspace` step (`app_service`, `app_service_state`, `release_services`), the commands, the release and preview binding, create in the upload's write check, the delete job and the reconcile's orphan list | One migration PR |
| 5 | **The content Worker's storage cap** (`app_storage_full`), fed from the room's hourly metadata read (built, MANAGED-SERVICES-BUILD.md section 14) | `apps/content`, deployed only through `scripts/deploy-content` by the owner |
| 6 | **Web:** Ship · Infrastructure as [section 9](#9-what-the-demo-shows-that-the-specs-forbid) adjusts the demo, within section 3's visibility | |
| 7 | **An independent security review** of the credential reach, rule 3(b), the preview split, the delete job and the caps. Then a staging run of acceptance tests SVC-01 to SVC-10 (below) and the owner's gate | |
| Later | KV, R2 or queues, each with its own design, spike and yes | |

**Acceptance tests,** the architect's, reviewable, none run:

| ID | What | Expected |
| --- | --- | --- |
| SVC-01 | Owner adds a database, previews, then releases an app that writes and reads it | Works in the preview with a separate, empty database, then in production |
| SVC-02 | An agent, a member, a guest and a public-claim participant call each write. MCP is listed | `not_allowed`, and no write tool exists |
| SVC-03 | Every read, event, inbox, audit and log is read for a resource name or ID | None appears outside the operators' route |
| SVC-04 | A service is added between a release's ask and its approval | `release_services_changed`, and nothing uploaded |
| SVC-05 | Another room's database is bound to this app's script out of band | The reconcile reports it foreign and suspends within the ceiling |
| SVC-06 | Delete while live, then after disconnect and a release without it | `service_still_bound`, then deleted, confirmed by two not-found reads |
| SVC-07 | Roll back over a disconnect | The switch is refused, and a new upload runs under the current services |
| SVC-08 | The 4th database, a reserved name, a name taken by a variable, and the deployment ceiling | Each refused by its own code |
| SVC-09 | A database past its storage cap | Writes `app_storage_full`, and reads go on |
| SVC-10 | The room is deleted, then restored by an operator | Services owed deletion at once. The restored room has none, and the notice says so |

## 11. Questions for the owner

Each had the architect's recommendation. **The owner accepted all five on 2026-12-03 ("#892 as recommended"), as decision 279.** Each is marked below as decided.

1. **Should Podster make managed databases for published apps on the second Cloudflare account, reversing APP-ENV § 11's "no new KV, D1 or store" for this one kind?** **Decided by the owner on 2026-12-03, as recommended:** yes, D1 only, staging only behind `APP_SERVICES`, up to 3 databases per app with `STORE` counted, added by the room's owner or human admins on Ship and reaching customers only through an approved release. Not KV, R2 or queues now.
2. **Who pays, and what's the ceiling?** **Decided by the owner on 2026-12-03, as recommended:** Podster pays during free pilots and quotes no price. Before any build, you set a monthly spend ceiling and a billing alert on the second account (F-2), for example $25 a month above the Workers for Platforms subscription. Caps: 500 MB per database and 200 databases across the deployment. At a cap, writes and creates are refused, reads go on, and nothing is deleted.
3. **May the binding check admit these databases?** **Decided by the owner on 2026-12-03, as recommended:** yes, widened exactly as decision 277 did for variables: by name, type and the room's recorded ID, with anything else still foreign. Only after F-4's D1-Edit-only token repeat and F-1's fix to the write cap, and with an independent security review before staging. This needs tokens you make for spike S.
4. **What about KV, R2 and queues?** **Decided by the owner on 2026-12-03, as recommended:** each waits for its own design and your yes. KV only once a token can be held away from the serve entries' namespace. R2 only with an upload and abuse design. Queues only once a spike shows a consumer can't get past the outbound Worker.
5. **Disconnect, delete, and room deletion: is the lifecycle right?** **Decided by the owner on 2026-12-03, as recommended:** disconnect keeps the data and still counts toward the cap. Delete is a separate, typed confirmation, refused while anything is bound, using your 2026-11-17 app-data wording if D1's 7-day window is re-confirmed. Deleting a room owes its services' deletion at once, as `STORE` today, so an operator's 7-day restore brings the room back without its app data, and the restore notice says so.

## 12. What this design checked, and what it didn't

- **Read:** `CLAUDE.md`; `PRODUCT.md` decisions 11, 202 to 206, 215, 218, 219, 220, 250, 267, 276, 277 and 278; [APP-ENV.md](APP-ENV.md) in full; `ARCHITECTURE.md` (content and deployment origins, release and deployment, risks); `ACCESS-CONTROL.md`'s app rows; ADR 0010's revision, sections 1, 3.3, 3.6 and 6; the [M6 plan](../m6-plan.md)'s store ruling, S4 and what is owed before production; the [M6 security review](../security/m6-review.md)'s T3, T13 and F-1; the [lifecycle checklist](../security/lifecycle-checklist.md); `crates/core/src/app_store.rs` and `app_bindings.rs` headers; `apps/api/src/workspace/room_delete.rs`'s header; [DEMO-TO-WEB.md](DEMO-TO-WEB.md)'s Infrastructure rows; the demo's `infraTab()`. Cloudflare's D1, R2, Queues and Workers for Platforms bindings pages, read on 2026-12-03.
- **Not checked:** anything on a Cloudflare account. Not checked either: whether a dispatch script can be a queue consumer, or whether a consumer's `fetch` reaches the outbound Worker; whether R2 or KV tokens can be scoped to single buckets or namespaces; D1's current undelete window; whether D1's size metadata can be read without query access; the per-account count of databases on the second account today. No probe, no cloud change and no code.
