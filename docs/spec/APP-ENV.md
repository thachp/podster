# App environment variables and secrets

Status: **accepted by the owner on 2026-11-29,** in the words "Accept all", to all ten recommendations in [section 13](#13-questions-for-the-owner). It is [decision 277](PRODUCT.md#decisions-needed). The owner had answered "Yes, design it" the same day to "Should apps get environment variables and secrets you set on Ship?". Plain variables (stage 1) are built, and `APP_ENV` is `"true"` for staging alone since 2026-11-29, after the owner's "Yes, switch on" that day. Their first staging check ran on 2026-12-25 and passed what needs no release ([report](../app-env-staging-report.md)). Secrets are built in the API (slice 5a to 5c, 2026-12-30, under [ruling 133](RULINGS.md#ruling-133), question Q-B) and fail closed: until the owner sets `APP_ENV_KEY`, a secret is refused 503 `secret_storage_unavailable` and nothing is stored. Ship's secret field (5d) isn't built. Still owed before any build reaches the provider: spike V on the second account, with tokens the owner makes, and `APP_ENV_KEY`, the owner's to set. The limits in [section 2](#2-variables-and-secrets) stay the architect's figures, reviewable, and the engineering sketches (routes, storage, codes) are settled in each PR's review.

It **reverses [decision 206](PRODUCT.md#decisions-needed)** ("none in M6: a room's user Worker has no binding and no secret") for apps with code, and replaces the line "no secret, ever" in [ADR 0010's revision, section 6](../adr/0010-revision-apps-are-workers.md#6-what-an-apps-code-may-reach). It takes Ship · Settings' environment section out of [decision 267](PRODUCT.md#decisions-needed)'s deferred list. Everything else those records say stands.

## Contents

1. [What stands today](#1-what-stands-today)
2. [Variables and secrets](#2-variables-and-secrets)
3. [Who may do what](#3-who-may-do-what)
4. [Secret handling](#4-secret-handling)
5. [Releases: binding, approval and rollback](#5-releases-binding-approval-and-rollback)
6. [Previews](#6-previews)
7. [Not repository configuration (decision 220)](#7-not-repository-configuration-decision-220)
8. [Commands, reads, events and contracts](#8-commands-reads-events-and-contracts)
9. [Deletion](#9-deletion)
10. [Threats](#10-threats)
11. [Cost and abuse](#11-cost-and-abuse)
12. [Staging rollout and acceptance tests](#12-staging-rollout-and-acceptance-tests)
13. [Questions for the owner](#13-questions-for-the-owner)
14. [What this design checked, and what it didn't](#14-what-this-design-checked-and-what-it-didnt)

## 1. What stands today

Facts this design builds on, read from `main` at `80f1f8c3`:

- **One script per release.** Each release is uploaded as its own script, `<label>.rel_<id>`, in the dispatch namespace (`apps/api/src/content_provider.rs`, `podster_core::release::script_name`). A room keeps the live script and the one before it, and a third while one uploads ([decision 203](PRODUCT.md#decisions-needed)). Previews have their own namespace and scripts ([M8 plan, 3.1](../m8-preview-plan.md#31-pieces)).
- **Bindings are written by Podster at upload, and only there.** The script's metadata is Podster's own: the assets configuration, the compatibility date, `main_module`, and `bindings`, which today is empty or the one store, `STORE` (`apps/api/src/content_provider/upload.rs`, `podster_core::app_store::bindings_json`). A static release gets no bindings.
- **Nothing in a repository becomes configuration.** A release that carries code is refused if it holds a `wrangler` file (`CONFIG_FILE_NAMES`) or a manifest key that is Worker configuration, `vars` and `secrets` among them (`CONFIG_KEYS`, `crates/core/src/app_code.rs`).
- **The bindings check afterwards.** The reconcile reads each script's bindings and treats anything but `STORE` as foreign, a secret included (`crates/core/src/app_bindings.rs`, rule 3(b)). This design has to widen that check exactly, not loosen it.
- **Outbound is refused.** Every `fetch()` an app makes goes to the outbound Worker and gets a `403`, and sockets don't open ([ADR 0010 revision, 3.6](../adr/0010-revision-apps-are-workers.md#36-limits-and-outbound)). A list of allowed hosts per room is stage 4 and the owner's.
- **Release configuration is versioned and rechecked.** `release_config.version` rises on each change, and every pass of the release job asserts the version the release was asked under is still current (`config_version_now` vs `config_version_asked`, `crates/core/src/release.rs`).
- **A sealed-secret precedent.** An A2A bearer token is sealed with AES-256-GCM under `A2A_TOKEN_KEY`, a Worker secret the owner sets, bound by its associated data to the agent and registration version, write-only, and never in a read, event, inbox or log (`crates/egress/src/endpoint.rs`, [ADR 0007](../adr/0007-a2a.md#outbound-offers-to-a-registered-endpoint)).
- **A fingerprint precedent.** The idempotency record hashes the request body, and a person invitation's address is left out of the hash so the kept record can't confirm a guess (`person_invitations::fingerprint_body`).
- **The demo** (`apps/demo/index.html`, Ship · Settings) shows: a name, a Secret switch (a secret can't be made plain again), a live value, and "In previews": the same or a different value for a plain variable, a placeholder or a separate key for a secret. Plain values are shown to people and agents; agents see a secret's name only. "Changes reach the live site with the next release." A callout says a planned task needs a key, and offers to add that name.

## 2. Variables and secrets

A **variable** is a name and a value that an app's code reads at run time. It is one of two kinds:

| Kind | What it's for | Who can see the value | Bound as |
| --- | --- | --- | --- |
| **Plain** | Settings that aren't sensitive: a timezone, a support address, a feature switch | People who may read plain values ([section 3](#3-who-may-do-what)) | `plain_text` binding |
| **Secret** | Values that grant something: a webhook signing key, an API key, a session signing key | Nobody, after it is saved | `secret_text` binding |

**How an app reads them.** As Worker bindings on `env`: `env.SHOP_TIMEZONE`, `env.EMAIL_API_KEY`. Podster writes them into the script's metadata at upload, beside `STORE`. Nothing is written into files, and nothing is injected into HTML. **A static release gets none:** it has no code to read them, and Podster never rewrites a static file. The approval dialog says so when a room with variables releases a static site.

**Names.**

| Rule | Value | Why |
| --- | --- | --- |
| Pattern | `^[A-Z][A-Z0-9_]{0,63}$` | Valid as a JavaScript property and a binding name; the demo upper-cases already |
| Reserved: exact | `STORE`, `ASSETS` | `STORE` is the app's store (`STORE_BINDING_NAME`); `ASSETS` is the platform's usual assets binding name |
| Reserved: prefixes | `PODSTER_`, `CF_`, `CLOUDFLARE_`, `WORKERS_`, `__` | Room for Podster's own later bindings and the platform's |
| Unique | One variable per name, compared exactly | Names are already upper-case |

**Limits, architect's, reviewable:**

| Limit | Value |
| --- | --- |
| Variables per app | 32 |
| One value, plain or secret, production or preview | 4 KiB of UTF-8, no NUL |
| All values together, both environments | 64 KiB |
| Changes per room | 60 an hour |

They sit well under the platform's own limits for a Worker's variables and secrets (Cloudflare documents a count and a per-value size; neither was re-read for this design, and spike V checks them for a dispatch namespace).

**Changing kind.** Plain to secret is allowed and takes a new value. **Secret to plain is refused** (`env_secret_to_plain`), as the demo says, since it would show the value. To do it, remove and add.

## 3. Who may do what

Podster's rule is that the people who configure and approve releases are the room's owner and its admins, as people, and never an agent ([decision 215](PRODUCT.md#decisions-needed)). Variables are release configuration, so they follow it.

| Action | Owner and human admins | Member people | Agents with a role | Guests, public-claim participants | Operators |
| --- | --- | --- | --- | --- | --- |
| Add, change, replace, remove | Yes | No | **Never** | No | No |
| List names and kinds | Yes | Yes | Yes | No | Yes, through the operators' route |
| Read a plain value | Yes | Yes (Q3) | Yes, with the Member or Coordinator preset (Q3) | No | No |
| Read a secret value | **No one, ever** | | | | |
| Ask for a variable to be added | (they add it) | Later (Q4) | Later (Q4) | No | No |

- **Agents never set, change or remove a variable, plain ones included.** Agent content is data and never becomes configuration or permission. A plain value can matter as much as a secret: once outbound exists, `API_BASE_URL` decides where an app sends what it holds. No capability reaches the write commands, and `crates/policy` refuses an agent whatever role is stored for it.
- **Agents may need the names.** A coding agent writes `env.TEXTING_API_KEY` and never needs the value. So names and kinds are readable by agents with a role, as the demo shows. Names never appear on a public room's public read surface.
- **Organization admins' oversight** ([decision 7](PRODUCT.md#decisions-needed)) covers their agents' tasks and inboxes. It gives no variable read, since a variable is the room's, not the agent's.
- **An agent asking for a variable (Q4).** Decided for later, not the first pass: an agent may ask for a name, a kind and one line of why. The ask is data: the name is checked against the pattern, and the line is inert text shown to the room's owner and admins as a "needs you" item. **The ask grants nothing, carries no value, and a person enters the value.** Until then an agent asks the way it asks for anything, in a task or a message, and the demo's callout can come from the plan, not from a new object.

## 4. Secret handling

**The rules, each tested:**

1. **Write-only.** A secret's value goes in once and never comes out. No read answers it, to anyone: not `getAppEnv`, not a release's record, not an error, not the operators' route.
2. **Never logged.** Logs carry the room's and release's IDs, counts and codes. Not values, and not names either, since names are written by people and logs carry IDs only.
3. **Never in events, audit, inbox or outbox.** These carry the variable's name, its kind and the set's version. `audit_event.prior_json` and `new_json` hold names, kinds and preview modes only.
4. **Never in the idempotency record.** The request's fingerprint leaves the value out, as `fingerprint_body` does for an invitee's address; the stored answer never holds it. A retry with the same key and a different value is told apart by the rest of the body plus a keyed hash of the value (HMAC under a subkey of the sealing key), never by an unsalted hash, which would confirm a guessed low-entropy value.
5. **Never shown in the web.** The field is a password field with `autocomplete="off"`, cleared on save, and the row shows dots. "Replace" asks for a new value; there is no "reveal".
6. **Never given to an agent or a preview.** No capability, MCP tool, inbox item or offer carries it. A preview script never receives a production secret ([section 6](#6-previews)).

### Where values are stored at rest

The choice is forced by one fact: **a release is a new script, and a script's bindings are fixed at upload.** Cloudflare's script secrets can be inherited only by a later version of the same script, not by another script. So whatever holds the value must be able to write it to each new release's script.

| Option | How | For | Against |
| --- | --- | --- | --- |
| **(A) Sealed in the room, written at upload. Recommended** | The `Workspace` DO keeps each secret sealed with AES-256-GCM under `APP_ENV_KEY`. At upload the room unseals it in memory for that one call and writes it as a `secret_text` binding in the script's metadata | Works with one script per release, rollbacks and previews; the value lives where authority is decided; one precedent already built (A2A tokens) | A key to manage; anyone who can deploy the API Worker and read its secrets could unseal |
| (B) Cloudflare only | A person's value is put straight onto a script through the namespace's script secrets API, and Podster keeps nothing | Podster never holds the value | Each release is a new script, so the person would re-enter every secret on every release and rollback. Not workable |
| (C) A separate secrets store product | A managed store bound to app scripts | Values out of Podster's storage | A new billed resource and binding kind; not read for dispatch namespaces; the binding check would have to admit a store any script could bind. Not now |

**Under (A), the sealing:**

- **Algorithm and binding.** AES-256-GCM, a fresh 12-byte nonce per seal, stored as `v1:<key id>:<nonce><ciphertext>`. The associated data binds the room's ID, the name, the environment (`production` or `preview`) and the value's own change number. So a sealed production value can't be opened as a preview value, or moved to another room or name, even by a bug that copies rows. *As built (2026-12-30):* the change number bound is the set's version at the value's write (`app_env_sealed.written_version`), which only rises and so never repeats after a remove and re-add, as a row's `change_no` would. The seals live in their own table, `app_env_sealed` (room step 134), beside `app_env`, so the step runs again safely.
- **Subkeys** ([ruling 133](RULINGS.md#ruling-133)). `APP_ENV_KEY` is never used directly: HKDF-SHA256 with an empty salt derives one subkey per use, by its label: `podster-app-env/seal/1` for sealing, `podster-app-env/fingerprint/1` for rule 4's HMAC, and `podster-app-env/key-id/1` for the key ID (its first 8 bytes, as 16 hex characters) (`podster_core::app_env_seal`).
- **The key.** `APP_ENV_KEY`, 64 hex characters, a Worker secret on `podster-api` only, set by the owner through a wizard. A malformed or missing key fails closed as unset: plain variables still work, a secret can't be set (`secret_storage_unavailable`, 503), and a release in a room with secrets waits with that code. The API logs `app_env.key_invalid` with nothing of the value.
- **Rotation.** `APP_ENV_KEY_PREVIOUS` opens values sealed under the old key ID. *As built (2026-12-30): opening with the previous key is built; re-sealing on a room's alarm and the key-ID counts on the operators' route aren't yet (a value is re-sealed under the current key when a person replaces it).* Each room re-seals under the current key on its next write or its next alarm, and a count of values still under the old ID is on the operators' route. When it reaches zero the owner removes the previous key. Losing both keys leaves values unopenable: releases in those rooms wait `env_unsealable`, and owners and admins are told to enter them again. Nothing guesses.
- **Rotating a value** is a person's "Replace". It takes effect with the next release ([section 5](#5-releases-binding-approval-and-rollback)). Revoking a leaked key at the service that issued it is the real fix, and the UI says so.

**How values reach the upload.** The upload's step 5, the room's transaction that already reads the store's binding from the room's record (`release_upload.rs`), also reads the variable set at the release's recorded version, unseals the secrets, and hands the job a list of bindings for step 6, the script write. That list lives for one call, is never stored, retried from memory or logged, and is rebuilt from the room on a retry. The metadata gains entries of the forms `{"type":"plain_text","name":…,"text":…}` and `{"type":"secret_text","name":…,"text":…}`, written by `crates/core` from the room's rows, never from a release's files. Inline `secret_text` in the upload metadata is recommended over a separate call to the script secrets API, so the script and its secrets are one write and a script never exists with half its bindings. **Whether a dispatch namespace's upload with a completion token takes them inline, and what the reconcile's read gives back for each, is spike V's to show.**

**The bindings check, widened exactly.** Each release records the names and kinds it was given (never values): for each plain value an unkeyed SHA-256 salted by the release's ID, and for each secret the set's version at its last write, never a hash of it ([ruling 133](RULINGS.md#ruling-133)). Rule 3(b) then allows exactly `STORE` plus that list, by name and type. A plain value read back that doesn't match its hash, a secret the list doesn't name as a secret, or any other binding stays foreign, with the same finding and suspension ceiling as today. None of this needs `APP_ENV_KEY`, so a missing or rotated key never turns a healthy script foreign.

**What an operator can see:** names, kinds, counts, the set's version, which release carries which version, and key-ID counts. Never a value. **Said plainly:** a person who can deploy `podster-api` and read its Worker secrets could change code to unseal values, and an owner with the second account could read a script's binding names in Cloudflare's dashboard. Cloudflare doesn't return a `secret_text` value through its API. These are the same trust boundaries as A2A tokens and Podster's own secrets.

## 5. Releases: binding, approval and rollback

**Values are bound at release time, never live.** A change does nothing to what is served until a release uploads a new script with it, as the demo says. Applying a change to a live script would change served code's inputs without a release, an approval, a marker or a record, so it isn't offered.

- **The set has a version.** `app_env_state.version` rises on every add, change, replace and remove, as `release_config.version` does.
- **A release records the version it was asked under,** and the approval names it. The approval dialog shows the version and what differs from the live release, by name and kind: added, changed, removed. A secret shows as "replaced", never its value.
- **A change after the ask ends the release.** The recheck on every pass asserts the recorded version is still current, exactly as it asserts the configuration version, and fails the release `release_env_changed` otherwise. So what was approved is what is uploaded. The person asks again; asking and approving their own request is allowed to owners and admins already ([Release policies](RELEASE-POLICIES.md#who-asks-and-who-approves-each-release)).
- **Changing only a value** is a release of the live commit with the new version: the same request, the same approval, one of the room's 20 asks a day. A secret change needs the same approval as a release (Q6), since the new value is an input to code that serves the public.
- **Approval body.** `approveRelease` takes `{ "build": … }` for a release from a preview today. It gains `env_version`, required when the room has any variable, and refused `release_env_changed` (409) if it isn't the release's.
- **The approval warning.** A release with code and secrets says: "This release's code can read N secrets: NAMES. Code you approve can send a secret's value to anyone who visits the app. Approve only code you've reviewed."

**Rollback.** The kept script carries the values it was uploaded with. So a switch rollback ([decision 203](PRODUCT.md#decisions-needed)) restores the earlier code **and its values**, and the dialog says which version it goes back to. One exception: **if any secret has been replaced or removed since that release, the switch is refused and the rollback becomes a new upload of that commit with the current values**, which core's `rollback_path` already offers as a path. A replaced secret is often a leaked one, and a rollback must not quietly put it back. A plain change keeps the switch.

## 6. Previews

A preview runs merged, reviewed code that no one has approved for customers ([decision 250](PRODUCT.md#decisions-needed)). So **a preview never receives a production secret.**

| Kind | Preview modes | Default |
| --- | --- | --- |
| Plain | The same value, or a different value | The same value |
| Secret | A placeholder, or a separate preview value | A placeholder |

- **The placeholder** is the binding present with the fixed value `podster-preview-placeholder`, so `env.NAME` is defined and an app can show the feature as off, as the demo says.
- **A separate preview value** is sealed with `preview` in its associated data. When it's set, the room compares it with the production value in constant time, in memory, and refuses `env_preview_matches_production` if they're the same. The form says to use a test key.
- **Enforced in core, not only in the job.** The preview upload's bindings are built by a function that is given preview rows only, the same type-level split as the preview's own `ServeState`. A sealed production value fails to open under the preview's associated data even if a bug passed it.
- **Isolation stands as M8 built it:** the preview's own namespace, its own store, the gated host, cross-origin isolation and the access epoch ([M8 plan, sections 3 and 5](../m8-preview-plan.md#5-access-control-on-preview-hosts)). Agents see a preview's state, not its link ([decision 253](PRODUCT.md#decisions-needed)), and nothing here changes that.
- **The build ID** ([M8 plan, 4.1](../m8-preview-plan.md#41-what-a-build-is)) leaves values out, since they differ between preview and production by design. A publish from a preview carries the build ID and, separately, the production set's version. The dialog says the code is the tested build and the values are production's.
- **A preview records its preview set's version** as a release does, and a change to a preview value takes effect with the next preview.

## 7. Not repository configuration (decision 220)

[Decision 220](PRODUCT.md#decisions-needed) and its code keep every piece of a Worker's configuration out of the repository: no `wrangler` file, no `vars`, no `secrets`, no bindings, nothing but `main` and `store` from the manifest (`CONFIG_FILE_NAMES`, `CONFIG_KEYS`). This design keeps all of that.

- **The values are set by people in Podster, not committed.** A repository can't add, rename, bind or remove a variable, and the manifest's refusal of `vars` and `secrets` stays.
- **Why that matters.** Configuration in a repository would be written by whoever's commit is merged, often an agent, and would change what is bound without the room's owner or an admin deciding it. Secrets in a repository would be public in public rooms, and in every clone and agent's copy everywhere else.
- **Names in code are only references.** Code that reads `env.X` where the room has no `X` gets `undefined`. Nothing in the code makes Podster create, ask for or bind anything.

## 8. Commands, reads, events and contracts

**CQRS, as every room command.** A command runs `crates/policy` (`authorize_app_env`: owner or human admin, standing holds, deployment switch on), then `crates/core` (`app_env_change`: name, reserved names, kinds, limits, preview rules, expected version), then commits the row, the version, the event, the outbox entry, the audit record and the idempotency record in one transaction in the `Workspace` DO. Reads come from the DO's current rows; no read model holds a value.

**Routes, sketched (the gateway translates; the API decides):**

| Operation | Route | Who | Notes |
| --- | --- | --- | --- |
| `getAppEnv` | `GET /v1/workspaces/{ws}/app-env` | Section 3 | `{ version, variables: [{ name, kind, value?, preview: { mode, value? }, set_by, updated_at }] }`. `value` only for plain variables and only to those who may read plain values. A secret's entry has no value field at all. While a production release is live, `live: { env_version, static, changes: { added, changed, removed } }` names, by name only and only to whoever `listReleases` lists the live release to, what a release asked now would carry that it doesn't, so Ship can offer a release of the live commit that carries only variable changes (section 5) |
| `setAppEnvVar` | `PUT /v1/workspaces/{ws}/app-env/{name}` | Owner, human admins | `{ kind, value?, preview: { mode, value? }, expected_version }`. Adding needs `value`. Changing a secret's preview mode alone may leave `value` out, keeping the stored one. *As built (2026-12-30): `value` is always required, and setting a secret always writes, as a Replace; leaving it out to keep the stored one is owed with Ship's secret field.* A secret's preview mode is `placeholder` (the default) or `different` |
| `removeAppEnvVar` | `DELETE /v1/workspaces/{ws}/app-env/{name}` | Owner, human admins | `expected_version` in the body |
| `requestRelease`, `approveRelease` | existing | existing | The release records `env_version`; approval takes `env_version` ([section 5](#5-releases-binding-approval-and-rollback)) |
| Operators | existing operators' route | Operators | Counts, versions, key-ID counts; no values |

Each command takes an idempotency key. Refusals: `not_allowed`, `version_conflict` (409), `env_name_invalid`, `env_name_reserved`, `env_limit` (409), `env_value_too_large`, `env_secret_to_plain`, `env_preview_matches_production`, `secret_storage_unavailable` (503), `env_rate_limited` (429), and `standing_unknown` (503) as elsewhere.

**Capabilities.** One read for agents, `list_app_env`, which answers names, kinds and, per Q3, plain values. No write capability. A later `request_app_env` only if Q4 is accepted.

**Events,** told to the room's managers as `release.config_set` is: `app_env.set { name, kind, version, environments }` and `app_env.removed { name, version }`. No value, no hash of a value.

**Storage, sketched** (forward-only, in the `Workspace` DO):

- `app_env(name PRIMARY KEY, kind, plain_value, sealed_value, preview_mode, preview_plain, preview_sealed, change_no, set_by, updated_at)`
- `app_env_state(version)`
- `release_env(release_id PRIMARY KEY, env_version, bindings_json)`: names and kinds, with an unkeyed hash for each plain value and the write version for each secret ([ruling 133](RULINGS.md#ruling-133)), for the approval's diff, the bindings check and the rollback rule
- *As built (2026-12-30):* the seals are in `app_env_sealed(name PRIMARY KEY REFERENCES app_env, sealed_value, preview_sealed, written_version)` (room step 134), not as columns of `app_env`, since a step must run again safely and SQLite has no `ADD COLUMN IF NOT EXISTS`. A secret's `app_env.preview_mode` is `same` for the placeholder and `different` for its own value

**Switches.** A deployment setting, `APP_ENV`, exactly `true` on staging only (set in `apps/api/wrangler.jsonc` on 2026-11-29, by the owner's "Yes, switch on"; production needs its own yes); off, the routes answer as unknown routes, as M6's do. Secrets also need a valid `APP_ENV_KEY`.

**`packages/contracts`** gains the three operations, the `AppEnv` schemas, `env_version` on `Release` and `approveRelease`, the capability, and the events. That PR merges on its own, as every contract PR does.

## 9. Deletion

| What happens | Variables |
| --- | --- |
| A variable is removed | Its row is deleted at once. Scripts already uploaded still hold it until they are deleted or replaced; the next release drops it |
| Release switched off, or any other unpublish ([decision 204](PRODUCT.md#decisions-needed)) | Scripts are deleted as today, and their Cloudflare copies with them. **The variable set is kept,** as release configuration is, so switching on again needs nothing re-entered |
| The preview is deleted | Its scripts go; preview values stay with the variables |
| The room is archived | Kept, sealed. Nothing is uploaded while archived |
| The room is deleted | Every `app_env`, `app_env_state`, `app_env_change` and `release_env` row is kept through the 7 days an operator may restore the room, and goes at its erasure (`room_delete::erase_if_due`, *built 2026-11-29*), and the scripts go through decision 204's room-deleted trigger. The owner's approved room-deletion wording ([decision 276](PRODUCT.md#decisions-needed), 2026-11-29) applies: "Your workroom is deleted now, and nothing can read it. Podster's operators can restore it for 7 days. After that its contents are erased, though Cloudflare keeps a backup of the room's records for up to 30 more days; its files are gone for good." The sealed values are in that backup, unopenable without `APP_ENV_KEY` |
| The person who set a value leaves | Nothing: the value is the room's |
| App data (the store) | Unchanged: its own deletion under [decision 220](PRODUCT.md#decisions-needed) (7) |

An owner or admin may remove every variable at once; it's one command with one version step.

## 10. Threats

| Threat | Path | Control | Residual |
| --- | --- | --- | --- |
| **A malicious commit reads a secret** | Approved code returns `env.SECRET` in a response, or stores it for its author to read back | Inherent: code that is meant to use a secret can read it. **The control is the approval gate:** review, merge, a person's release approval naming the set's version, and the warning above. Outbound stays refused, so the only exits are the app's own answers and store | A person approving bad code leaks the secret. Revoke at the issuer; takedown and Replace |
| An agent gets a value | Any read, tool, inbox, offer, event or error | Rules 1 to 6; no capability; policy refuses agents; tests read every agent-facing surface for a canary | None known |
| An agent redirects an app | Setting a plain `API_BASE_URL` | Agents never write variables | None |
| A preview gets a production secret | Upload bug, row copy, mode mix-up | Preview rows only by type; associated data binds the environment; equality refused; separate namespace | Preview values are visible to preview code, so they should be test keys |
| Logs | API, gateway, content Worker, the app's own `console.log` | IDs and codes only; values never pass through the gateway's logging; Podster sets no observability or tail consumer on app scripts (`observability` and `tail_consumers` are refused config) | The account holder's live tail in Cloudflare's dashboard could show an app's own output |
| The idempotency record or audit | Hash of the body; `new_json` | Value left out of the fingerprint; keyed hash only; audit holds names | None known |
| The sealing key | Leak of `APP_ENV_KEY` with DO storage | Key only in the API Worker's secrets; DO storage isn't reachable from outside | Anyone who can deploy the API can read values, as with A2A tokens |
| A foreign binding | Something writes a secret onto a script out of band | Rule 3(b) widened exactly; suspension ceiling as today | As today |
| A rollback brings back a leaked key | Switch to a kept script | Switch refused after a secret was replaced or removed | None known |
| Abuse as storage | Values as a free key-value store | 32 variables, 4 KiB each, 64 KiB total, 60 changes an hour | None material |

## 11. Cost and abuse

- **No new billed resource.** Bindings in a script's metadata cost nothing more on Cloudflare's published model; there is no new KV, D1 or store. Spike V confirms nothing in the namespace bills them apart.
- **No new uploads.** A change waits for the next release, which counts against the room's 20 asks a day and its hourly uploads as any release. A value-only release reuses the commit's files, which the provider already holds, so it's cheap.
- **Changes are rate limited** at 60 an hour per room, so a script can't churn the DO or the audit.

## 12. Staging rollout and acceptance tests

**Order,** each its own PR, staging only, behind `APP_ENV`:

1. **Spike V,** on the second account with tokens the owner makes: upload a dispatch-namespace script with a completion token and inline `plain_text` and `secret_text` bindings; read its bindings back (names and types, no secret value); confirm `bindings_inherit=strict` carries nothing from an earlier script; check the platform's count and size limits; confirm an outbound Worker still sees every `fetch`. A cloud action, the owner's.
2. **Contracts,** alone, merged first.
3. **Plain variables:** `crates/policy`, `crates/core`, the DO tables, release binding and approval with `env_version`, the upload's `plain_text`, and rule 3(b) widened.
4. **Secrets:** `APP_ENV_KEY` (the owner, by wizard), sealing, `secret_text`, preview modes, the rollback rule.
5. **The web:** Ship · Settings' environment section as the demo shows it, within section 3's visibility.
6. **An independent security review** of the sealing, the fingerprint, the upload, the preview split and the bindings check, then a full staging run and the owner's gate.
7. **Later, if accepted:** agents asking for a name (Q4).

**Before secrets** (*2026-11-29*, the security review of PR 700, which built step 3 with step 5 for plain variables): two things that are fine for plain values, which the room's people read anyway, must change before the secret slice hashes or stores any secret:
1. **The stored replay answer.** `setAppEnvVar` answers the whole set, and `command_checked` keeps that answer in the idempotency record, plain values included. A secret's entry must carry no value there, and its value must be left out of the request's fingerprint (rule 4), so neither the record nor a replay ever holds one. *Built 2026-12-29:* the fingerprint keeps each value only as a digest under its name (`podster_core::app_env::fingerprint_digest`): a plain value's unkeyed, any other kind's an HMAC under the subkey, and, while no `APP_ENV_KEY` exists, none, so the value is left out; the answer, and so the stored replay, gives no value for a kind that `value_answered` says isn't read back. The secret slice supplies the subkey and adds `Secret` to both exhaustive matches. **It MUST refuse a secret set before `command_checked` whenever the subkey is missing, and must never store a secret without it:** with no key every secret's fingerprint is the same, so a retry with a different secret would otherwise replay the first answer.
2. **The value hash.** A release records each plain value as an unkeyed SHA-256 over the release's ID, the name and the value (`podster_core::app_env::value_hash`). It must become an HMAC under a subkey of `APP_ENV_KEY` before any secret is hashed, as rule 4 says, so a kept hash can't confirm a guessed low-entropy secret. *Ruled 2026-12-30 ([ruling 133](RULINGS.md#ruling-133), option B1):* no secret is ever hashed into a release's record, so the trigger never comes. Plain values stay unkeyed by ruling; a secret is recorded by its name, kind and the set's version at its last write. The approval's diff, the rollback compare and the reconcile never depend on the key.

**Acceptance tests,** run against staging. *2026-12-30:* once slice 5a to 5c is deployed, ENV-12's expected row is the one in the table (503 `secret_storage_unavailable` with no key), and `e2e/app-env-staging.mjs` checks it; the secret cases of ENV-02, 07, 08, 13, 14 and 15 become runnable only after the owner sets `APP_ENV_KEY`. *Status 2026-12-25:* ENV-03 and ENV-04 passed on staging, over the API, MCP and the web app; ENV-12 and ENV-13 passed as built, with `kind: "secret"` refused `env_secrets_not_available` (409) and the secret cases of ENV-13 not run; ENV-01, ENV-05 to ENV-09 and ENV-11 weren't run, since each needs a release; ENV-02, ENV-10, ENV-14 and ENV-15 wait on secrets or a provider read ([report](../app-env-staging-report.md)).

| ID | What | Expected |
| --- | --- | --- |
| ENV-01 | Owner adds a plain variable and releases an app that returns it | The app answers the value |
| ENV-02 | Owner adds a secret holding a canary; every read is called by owner, admin, member, agent and operator; events, inbox, audit and the idempotency replay are read; API logs are tailed | The canary appears nowhere |
| ENV-03 | An agent, a member, a guest and a public-claim participant call set and remove; MCP is listed | Refused `not_allowed`; no write tool exists |
| ENV-04 | A member and an agent read the set | Names and kinds (and plain values per Q3); no secret field |
| ENV-05 | A value changes between request and approval, and between approval and upload | `release_env_changed` each time; nothing uploaded |
| ENV-06 | A value changes and no release follows | The live app still answers the old value |
| ENV-07 | A preview of an app reading a secret, with placeholder and with a separate value | Placeholder, then the preview value; never the production canary |
| ENV-08 | Roll back after a plain change; roll back after a secret Replace | First switches and restores the old value; second re-uploads with the current value |
| ENV-09 | A static release in a room with variables | No bindings written; the dialog says so |
| ENV-10 | A secret binding the room didn't record is put on a script out of band | The reconcile reports it foreign |
| ENV-11 | The room is deleted | Rows gone; scripts deleted, confirmed by Cloudflare's read |
| ENV-12 | `APP_ENV_KEY` unset | Plain works; a secret is refused 503 `secret_storage_unavailable` |
| ENV-13 | 33rd variable, a 5 KiB value, `STORE`, `PODSTER_X`, secret to plain, a preview secret equal to production | Each refused by its own code |
| ENV-14 | An idempotent retry with the same key and a different secret value | Refused as a different request; the stored record holds no value |
| ENV-15 | Cloudflare's read of a released script | Names and types only; no secret value |

## 13. Questions for the owner

Each has the architect's recommendation. **The owner accepted all ten on 2026-11-29 ("Accept all"), as decision 277.**

1. **Should apps with code get plain variables and secrets, set on Ship, reversing decision 206?** Recommended: yes, both, staging only behind `APP_ENV`, with plain variables built first and secrets in the next slice.
2. **Who may add, change, replace and remove them?** Recommended: the room's owner and human admins only, as people. Never an agent, plain variables included.
3. **What do others see?** Recommended: member people and agents with a role see names and kinds, and plain values too, as the demo shows (agents only with the Member or Coordinator preset). Guests and public-claim participants see nothing. No one ever sees a secret's value.
4. **May an agent ask for a variable?** Recommended: not in the first pass. Later, an agent may ask for a name, a kind and one line of why, shown to owners and admins as a "needs you" item; the ask grants nothing and a person enters the value.
5. **When does a change take effect?** Recommended: with the next release only, never live on a served script.
6. **Does a change, a secret included, need a release's approval?** Recommended: yes. A value-only change is a release of the live commit, asked and approved as any release; the approval names the variable set's version, and a change after the ask ends the pending release (`release_env_changed`).
7. **Does a rollback restore the old values?** Recommended: yes, a switch restores the earlier code and its values, except that after any secret is replaced or removed the switch is refused and the rollback re-uploads that commit with the current values.
8. **What do previews get?** Recommended: plain variables the same or a different value; secrets a placeholder by default, or a separate preview value that may not equal production's. Never a production secret.
9. **Where are secret values kept?** Recommended: sealed in the room's Durable Object under a new API Worker secret, `APP_ENV_KEY`, set by the owner through a wizard, and written to each release's script as a `secret_text` binding at upload; spike V on the second account first, with tokens the owner makes.
10. **Secrets before outbound access?** Recommended: yes, said plainly: until stage 4's allowed hosts, a secret is useful only for checking inbound webhooks and signing what the app issues, not for calling outside APIs. This design widens no outbound access.

The limits in [section 2](#2-variables-and-secrets) (32 variables, 4 KiB a value, 64 KiB in all, 60 changes an hour) are the architect's and reviewable, not a question.

## 14. What this design checked, and what it didn't

- **Read:** `CLAUDE.md`; `PRODUCT.md` decisions 202 to 206, 213, 215, 216, 218, 220, 249 to 259, 267 and 273 to 275; `ARCHITECTURE.md`; `ACCESS-CONTROL.md`; [Release policies](RELEASE-POLICIES.md); the [M8 preview plan](../m8-preview-plan.md) and its [security review](../security/m8-review.md); ADR 0007's token sealing and ADR 0010's revision, sections 3.6 and 6; `apps/api/src/workspace/release_*.rs` headers, `release_upload.rs`, `release_config.rs`, `release_approval.rs`, `release_rollback.rs`; `apps/api/src/content_provider.rs` and `content_provider/upload.rs`; `crates/core/src/app_code.rs`, `app_bindings.rs`, `app_store.rs`; `crates/egress/src/endpoint.rs`; the idempotency fingerprint in `workspace.rs` and `person_invitations.rs`; the demo's Ship · Settings.
- **Not checked:** anything on Cloudflare. Whether a dispatch namespace's upload takes inline `secret_text` with a completion token, what its bindings read returns, its count and size limits, and how `bindings_inherit=strict` behaves are all spike V's. Cloudflare's documentation wasn't re-read for this design. No probe, no cloud change and no code.
