# Spike S: a D1-Edit-only token, and D1 bindings on a dispatch script

**For the architect, as evidence for [Managed services](../spec/MANAGED-SERVICES.md): F-4 (slice 0) and spike S (slice 1), issue #892.** Run on 2026-12-07 against `main` at `3aeb63e66e9b75b6b656a3f74f16133673e35cfd`, with the owner's approval, token, spend ceiling and billing alert of 2026-12-07. It recommends at the end. MANAGED-SERVICES.md itself isn't changed here.

## What was run

- **Where:** the second Cloudflare account only, staging only. Its dispatch namespace is named in the owner's file for it.
- **Credentials:** two, read from the owner's files into memory and sent only in an `Authorization` header (and, for the account and namespace, in URLs) to `api.cloudflare.com`. None was on a command line, in a log or here.
  - **The D1-only token** the owner made for this spike: Account · D1 · Edit, nothing else, the second account only.
  - **The existing deploy token** for the second account (Workers Scripts Edit), used only for the binding steps, which spike S's row in section 10 asks for ("bind three D1 databases to one dispatch script and read the bindings back").
- **The runner:** a throwaway Node script, kept outside the repository because this is a documentation branch. It is spike V's runner reshaped: the same assets completion token and `PUT …/scripts/<name>?excludeScript=true&bindings_inherit=strict` write that `apps/api/src/content_provider/upload.rs` makes. A guard refused any non-`GET` that wasn't a D1 create, a call on a database the run had created, a write to a namespace script named `spike-s-<run>-*`, the assets upload, or one KV probe aimed at a random namespace ID. Main run `faee87` from 15:03:21 to 15:03:44 UTC, then follow-up `037a49` from 15:04:07 to 15:04:10 UTC.
- **The record:** [`spike-s-results.jsonl`](spike-s-results.jsonl) holds every step, redacted. The tokens, the account and the namespace are replaced by placeholders. Each real database ID is mapped to a fixed fake UUID (`00000000-0000-4000-8000-00000000000N`), so equality still shows, and any other UUID or 32-hex value is masked. A check of both files for the four real values and for any unmapped UUID found none.
- **What it made:** four D1 databases, `spike-s-faee87-a`, `-b`, `-c` and `-x`, and one namespace script, `spike-s-faee87-app`. All are deleted (see Cleanup). Two more names were attempted with the D1-only token and refused, so they were never made: the namespace script `spike-s-faee87-d1try` and the account script `spike-s-037a49-acct`.
- **Not touched:** any other database, script or Worker, KV, R2, queues, DNS, zones, routes, the namespace's settings, the content and outbound Workers, secrets, and the staging account. No request was sent to any script.

## Answers

### 1. The D1-only token creates, lists, queries and deletes databases. **Yes.**

| Call (D1-only token) | Answer |
| --- | --- |
| `POST …/d1/database {name}` ×4 | `200`. `result.uuid` holds the ID |
| `GET …/d1/database` (list) | `200`. 2 databases before the run, 6 during it and 2 after |
| `GET …/d1/database/<id>` | `200`. Keys: `created_at, file_size, jurisdiction, name, num_tables, read_replication, running_in_region, uuid, version` |
| `POST …/<id>/query`: `CREATE TABLE`, `INSERT` of 3 rows, `SELECT count(*)` | `200` each, and the count read back as `3` |
| `DELETE …/<id>` | `200`. A read afterwards gets `404`, code `7404` |

### 2. It can do nothing else. **Yes: every other kind was refused or came back empty.**

| Probe (D1-only token) | Answer | What it shows |
| --- | --- | --- |
| Namespace scripts list | `403` "No access to the specified resource." | Refused |
| Namespace script upload: assets session, and a plain `PUT` with no assets | `403` each. The deploy token then read the name as `script: null` | Refused, and nothing was written |
| Account script upload (follow-up) | `403`. The deploy token then read the name as `404` / `10007` | Refused, and nothing was written |
| Account script read by name (follow-up) | `403`, where the deploy token gets `404` / `10007` | Refused |
| Account scripts list | `200` with **0** entries, where the deploy token lists **2** | A list filtered to nothing, not a read |
| Workers subdomain | `403` / `10000` | Refused |
| KV namespaces list | `401` / `10000` | Refused |
| **KV value write**, to a random namespace ID | `401` / `10000` (authentication, not "not found") | **Refused before the namespace is looked up, so it can't write serve entries** |
| R2 buckets list, and a bucket read by name | `403` / `10000` each | Refused |
| Queues list | `403` / `10000` | Refused |
| Zones list, with and without an account filter | `200` with **0** zones | A list filtered to nothing: no zone read |
| Account details | `403` / `9109` | Refused |

In the other direction, the deploy token (Workers Scripts Edit) was refused every D1 call it made: the list (`401` / `10000`), a database's metadata (`401`), and `undelete` (`401`). **F-4 holds on the second account. A credential that makes, queries and deletes databases can't touch scripts, KV (and so serve entries), R2, queues or zones.**

### 3. Three D1 databases on one dispatch script, and the narrow binding check. **Works as designed.**

The deploy token wrote `spike-s-faee87-app` six times, each a strict write with an assets completion token, and read `GET …/scripts/<name>/bindings` after each one. Every write answered `200`. Each `d1` entry came back with exactly the keys `database_id, id, name, type`, and `id` equal to `database_id`. That is the field `apps/api/src/workspace/script_bindings.rs` `read_binding` takes.

Each real readback, with IDs mapped, went through `podster_core::app_bindings::check_with_services` at this commit, in a throwaway harness. `STORE` was recorded as `a`, and the release's recorded services are shown in the table:

| Write (name → database) | Read back | Release recorded | Verdict |
| --- | --- | --- | --- |
| `STORE→a, ORDERS→b, AUDIT→c` | the same 3 | `ORDERS=b, AUDIT=c` | `Clean` |
| `STORE→a, ORDERS→x, AUDIT→c` (another database under a recorded name) | the same | `ORDERS=b, AUDIT=c` | `Foreign(ServiceChanged)` |
| `STORE→a, ORDERS→b, AUDIT→b` (a recorded ID under another name) | the same | `ORDERS=b, AUDIT=c` | `Foreign(ServiceChanged)` |
| `STORE→a, ORDERS→b, AUDIT→c, EXTRA→x` (an extra database) | the same 4 | `ORDERS=b, AUDIT=c` | `Foreign(OtherStore)` |
| `STORE→a` only, strict | **`STORE` only** | none | `Clean` |
| no bindings, strict | **empty** | none | `Clean` |

- **Cloudflare checks only that a database exists.** The deploy token bound `x`, a database no "room" claimed, with no D1 permission of its own. That matches the store spike, and it is why rule 3(b) must run.
- **`bindings_inherit=strict` carries no `d1` binding over.** The last two writes dropped every database the earlier writes had bound. That differs from `secret_text` in spike V, which outlived every write. For D1, section 4's sentence holds.
- **Not tried:** binding the same name twice in one write (`ServiceTwice`). The core tests cover it, but whether Cloudflare even accepts a duplicate name wasn't read.

### 4. A database's size from its metadata, with a token that can't query it. **Not shown: no such token was available, and the evidence points to none existing.**

- `GET …/d1/database/<id>` gives `file_size` and `num_tables` without any query: `12288` bytes and 0 tables when new, then `16384` bytes and 1 table after 3 rows. So the 500 MB cap can be read from metadata, as section 6 wants.
- The token that read it is D1 Edit, which also queries (answer 1). The deploy token, with no D1 permission, was refused the metadata (`401`).
- The store spike found that **D1 Read also runs a `SELECT`** through the API ([M6 plan](../m6-plan.md), store spike results). The dashboard offers D1 only as Read and Edit. So no token tried so far reads size without being able to read rows. Whoever reads size can read the app's data, and the reconcile and size reads hold that reach.

### 5. D1's undelete window. **7 days (7 × 24 hours), and the D1 token itself can undelete.**

- **The docs, read on 2026-12-07:**
  - Cloudflare's API reference for [Undelete D1 Database](https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/undelete/) (`POST /accounts/{account_id}/d1/database/{database_id}/undelete`) says a database "can only be undeleted within 7 days (7 * 24 hours) of its deletion".
  - The [changelog of 2026-10-23](https://developers.cloudflare.com/changelog/post/2026-10-23-undelete-seven-day-window/), "D1 database undelete requests limited to the last 7 days", says requests for databases deleted more than 7 days ago fail.
  - [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) and the [limits page](https://developers.cloudflare.com/d1/platform/limits/) give 30 days on Workers Paid and 7 on Free, but only within a live database. Neither says anything about a deleted one.
- **Observed:** the D1-only token deleted `a` (`200`), then a read got `404` / `7404`. `undelete` with `{}` answered `200` with the same ID and name. A read then got `200`, with the same `file_size` and 1 table, and `SELECT count(*)` returned `3`. **Every row came back.**
- **What this means for the words.** The owner's 2026-11-17 wording ("Cloudflare keeps a recoverable copy for up to 7 days") is true for a deleted service database today, and can now be cited, as checklist item 7 asks. The recoverable copy can be reached by API with Podster's own D1 credential, not only through Cloudflare's support.
- **What this means for the delete job.** The job's two not-found reads, ten minutes apart, still mark "gone" correctly: a deleted database answers `7404` until someone undeletes it. But it is "deleted, recoverable for 7 days", not "erased".

### Cleanup. **Nothing is left live.**

- The script was deleted (`?force=true`, `200`) before any database, then read back as `script: null`. The namespace then listed its same 3 other scripts and no `spike-s-*`.
- Each of the 4 databases was deleted (`200`) and read back as `404` / `7404`, `a` after its undelete test. The D1 list after showed 2 databases, the same count as before, and no `spike-s-*`.
- The two refused names never existed.
- **As answer 5 shows, Cloudflare keeps the 4 deleted databases undeletable until about 2026-12-14 15:03 UTC.** They count toward nothing live, and no undelete will be sent.
- Each database was empty or held three rows of filler, so storage cost was nil.

## What this means for MANAGED-SERVICES.md

- **F-4 can be marked passed on the second account.** A token with D1 Edit alone makes, queries, deletes and undeletes databases, and reaches no script, KV namespace, R2 bucket, queue or zone. It is fit to be `CONTENT_STORE_TOKEN` for services (MANAGED-SERVICES-BUILD.md item 2).
- **Rule 3(b) as built judges real Cloudflare readbacks correctly.** That covers the clean case and the three foreign shapes tried. The readback's `id` field is the one parsed. Cloudflare also sends `database_id` with the same value, which is ignored, and that is safe as long as `id` stays.
- **Section 4 and section 8 item 7 can cite this run.** `bindings_inherit=strict` drops `d1` bindings not re-sent, and D1's undelete window is 7 days, per the API reference and changelog above.
- **Section 6's "read from metadata, never from a query" is right about the call, but not about the reach.** The metadata call needs a token that can also query. Record that the size reader (D1 Edit, or D1 Read) can read rows, and keep it in the same audited path as the delete job.
- **Worth adding to the deletion design:** Podster's own D1 token can undelete within 7 days. An operator's restore of a room (decision 276) could bring an app's data back within that window, where today the restore notice says the room returns without it. That is a product choice for the owner, not a change made here.

## What was verified, and what wasn't

- **Verified on the second account:** answers 1 to 3 and 5 by API calls, and answer 3's verdicts by the core function at the stated commit.
- **Not verified:**
  - a token that reads size without query access (none exists to try);
  - `ServiceTwice` from a real readback;
  - whether a bound database can be deleted while a script still binds it (the script was always deleted first);
  - D1's per-invocation query limit ([ruling 30](../spec/RULINGS.md#ruling-30));
  - anything through the content Worker;
  - the staging account;
  - billing (the invoice wasn't read).
- **Observed in passing, not examined:** the existing second-account deploy token's zones list answered `200` with 13 zones. Its zone reach is outside this spike, and the token wasn't changed.
