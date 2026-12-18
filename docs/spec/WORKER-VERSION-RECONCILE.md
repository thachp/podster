# Checking the content and outbound Workers' deployed versions

Status: **Accepted** for the four answers in section 5, by [ruling 121](RULINGS.md#ruling-121) (2026-12-16), and **built, off:** `apps/api/src/worker_versions.rs`, `crates/core/src/worker_version.rs` and the printed record in `scripts/deploy-content`. A short design for the M6 security review's F-3 (threat T22), written on 2026-12-16 so the architect could rule before anything was built. Line references are to `origin/main` at `2227fc73`. Switching the check on, the read token and the recorded versions on any deployment are the owner's, after the security review in section 4. The pushed operator email of question 4 is still owed before production.

**As built (2026-12-16, PR 1298):**

- **What the token can read.** Workers Scripts Read is account-wide. `CONTENT_VERSIONS_TOKEN` can read every script on the second account, every app's code and its plain-text bindings included, though it can change nothing. The API sends it only on the two deployments reads, and never logs it.
- **Who can read the findings.** `listTakedownFindings` answers only while `RELEASES` is on (operators only), so with release off nobody reads these findings, even with the check on.
- **A match deletes the difference.** A later pass that reads a match deletes the `worker_version_differs` row, so a swap that was put back before anyone read the record leaves no row. The operator alert emails of ruling 123, being built, send the difference as it first appears and send a cleared email when it goes, which keeps the evidence.
- **Statuses.** Besides `refused` (401/403) and `unavailable` (no answer, 429, 5xx), every other status, a 404 for a missing Worker among them, is `unshaped`.

Companions: [ADR 0010](../adr/0010-release-and-the-content-domain.md) · [M6 security review](../security/m6-review.md) · [Staging settings](../staging.md) · [Architecture](ARCHITECTURE.md).

## 1. The gap

- ADR 0010 limits what a holder of the scripts token can do partly by "**The reconcile checks the content Worker too:** it reads the content Worker's deployed version and compares it with the one Podster's deploy recorded" (`docs/adr/0010-release-and-the-content-domain.md:355`).
- The review's T22 row (`docs/security/m6-review.md:68`) says that control "isn't built", and F-3 (`:144`) says why it matters: a holder of `CONTENT_SCRIPTS_TOKEN` (Workers Scripts Edit, account-wide, `docs/staging.md:439`) "could replace `podster-content`, to serve anything on the domain, or `podster-outbound`, to let apps' `fetch` through. Nothing would notice until a person looked." The review's fix is at `:167`. The M6 plan carries it as owed before production (`docs/m6-plan.md:911`).
- On main, nothing in `apps/api` reads either Worker's deployments. The scheduled handler returns at once when no content provider is configured (`apps/api/src/reconcile.rs:1684-1704`), and its two passes look only at serve entries and the namespace's scripts. Only `scripts/deploy-content` reads a deployment (`:879-895`), at the owner's terminal.

## 2. Where each version comes from

**Expected version (what the owner deployed).** Today `scripts/deploy-content --deploy` deploys `podster-outbound` and then `podster-content`, takes each `Current Version ID` from wrangler's output (`:1068`, `:1086`), and writes only the content Worker's ID, with its commit, to `~/.podster/content-worker-built-from` on the owner's machine (`:1088`; format in `scripts/lib/content-drift.sh:13-15`). The outbound Worker's ID is printed and not kept. That file never reaches the API.

Proposed path to the API, with no agent deploying anything:

1. After a successful `--deploy`, `scripts/deploy-content` prints one more block: both version IDs as one line, `<content version> <outbound version>`, and the exact command `cd apps/api && npx wrangler secret put CONTENT_WORKER_VERSIONS --env staging`. Agents may edit the script and its selftest. They still never run it with `--deploy`.
2. The owner runs that command at the same terminal and pastes the line. That stores it as a secret on the API Worker in Podster's own account.
3. The API reads `CONTENT_WORKER_VERSIONS` as configuration on each pass. **It isn't kept in a Durable Object table.** This means no Moderation schema change, no route to write it and no operator screen.

Why this, rather than a Moderation table with an operator route or a KV key on the second account, is question 1. The point is that the record sits in a different trust domain from the Workers it checks. A holder of any second-account token, including the API's own scripts and routing tokens, can't change a secret on Podster's account. A Podster operator session can't bless a swapped Worker either, because no route writes the record.

**Deployed version (what is live).** For each of the fixed names `podster-content` and `podster-outbound` (constants in Rust, never from a client or a room), the check calls `GET /accounts/{CONTENT_ACCOUNT_ID}/workers/scripts/{name}/deployments`. It's the call spike G read (`spikes/m6-spike-g/RESULTS.md:86-88`) and the one `deploy-content` makes. It applies `deploy-content`'s `DEPLOYMENTS_SHAPE` check (`:881-883`) in Rust: the latest deployment must hold exactly one version at 100 %, and that version's `version_id` is the live one. Anything else is no answer. It uses a **new read-only token, `CONTENT_VERSIONS_TOKEN`**, on the second account with **Account → Workers Scripts → Read** only. It must differ from the scripts, routing and store tokens, and if it doesn't, the check counts it as missing (the same rule as `CONTENT_STORE_TOKEN`, `docs/staging.md:441`). The owner makes the token, as with every second-account token. See question 2.

Assumptions to confirm on the owner's first real read: the deployments list is newest first (spike G saw one entry), and a change to the Worker's bindings or settings through the API makes a new version. Route and custom-domain changes on the zone aren't versions and aren't covered here. `deploy-content` checks those at deploy time.

## 3. Switch, findings and failing soft

- **Switch: `CONTENT_VERSION_CHECK`**, a plain var, on only when it is exactly `true`, like `RELEASES`, `PREVIEWS` and `APP_SERVICES`. It is unset everywhere, so the check is off everywhere. While it is off, the check makes no Cloudflare call and records nothing. Setting it in `env.staging` (and later in production) is the owner's yes.
- **When it runs:** every 5 minutes, on the entries schedule, as its own Moderation call at `/reconcile/versions`. It runs before the handler's no-provider return, because a swapped content Worker serves the domain whether or not rooms have apps. That's two GETs per pass. Each GET has the provider's existing timeout, and the call has a fixed time budget.
- **What a difference produces:** one operator finding, and nothing else. **The check never deploys, rolls back, suspends an app or touches the stop.** Two new codes go into `takedown_finding`, both added to `OWN_ROOM` (`reconcile.rs:98`) so other kinds can't crowd them out:
  - `worker_version_differs`: the subject is the Worker's name. The `detail` is the live version ID, `split` when no single version is at 100 %, or `none` when nothing is deployed. It is told on the first pass that sees it and on every pass after, and removed by the first pass that reads a match.
  - `worker_version_unread`: the read failed, so nothing was decided. The subject is the Worker's name, with `refused` (401/403), `unshaped` or `unavailable` (timeout, 5xx, network) in `detail`. When the switch is on but a token or the record is missing, malformed or reused, the subject is `CONTENT_VERSION_CHECK` and the detail is `missing`. It is removed by the next good read.
- **Failing soft:** a failed read is never counted as a match or as a difference. It doesn't stop or fail the entries or scripts pass, which run as separate calls, and it leaves any open `worker_version_differs` row as it is. Log lines carry a code and the Worker's fixed name only, never a version ID, account ID or token.
- The finding is pulled, not pushed. Operators read it through `listTakedownFindings`, and no web screen shows findings today (question 4).

## 4. Contracts, tests and F-11

- **Contracts:** `packages/contracts/openapi.yaml` adds the two codes to `listTakedownFindings`'s prose (`:1980`). No new route, capability, error code or event. **No migration, and no Moderation or room schema change.** It's still a contracts PR, so it merges alone. `docs/staging.md`'s settings table gains the three settings, and `docs/m6-plan.md:911` and the review's F-3 row get a "built, off" note when it lands. `apps/api/wrangler.jsonc` doesn't change, because an absent setting means off.
- **Code touched:** `apps/api/src/content_provider.rs` (the deployments read and its shape), `apps/api/src/reconcile.rs` (the call, the codes, the scheduled hook), `apps/api/src/moderation.rs` (one path), and `scripts/deploy-content` with `scripts/test/deploy-content-selftest` (the printed block). The comparison is a pure function, either in `crates/core` (`worker_version::judge(expected, read) -> Match | Differs(detail) | Unread(detail)`) or in the API. Either way it has no I/O.
- **Tests, against the fake provider only:** `apps/api/test/fake-content.ts` answers `…/workers/scripts/<name>/deployments` from seeded deployments and records calls by kind and name, never with a token. A new spec covers these cases:
  - Off by default: zero deployments calls.
  - On and matching: no finding.
  - A differing ID: the live ID in `detail`.
  - Two versions at 50/50 (`split`) and an empty list (`none`).
  - 401 and 403 (`refused`), a malformed body (`unshaped`), and 500 or a timeout (`unavailable`).
  - Recovery: a good read removes both kinds of row.
  - A missing or reused token, and a malformed `CONTENT_WORKER_VERSIONS` (`missing`).
  - A failing version read leaves the entries pass's own result unchanged.
  - Captured logs never contain the seeded version IDs.

  The fake IDs are registered with `fakeIds(...)` and `FAKE_ID_BLOCKS` and checked with `node e2e/fake-ids-check.mjs --self-test`, and `node e2e/test-timing-check.mjs` also runs. The `deploy-content` selftest checks the printed block with fake version IDs.
- **F-11's stale comments** (`m6-review.md:152`), fixed in the same PR:
  - `content_provider.rs:8-10`, `app_stores.rs:12-17` and `custom_hostnames.rs:6-9` say no environment binds their settings, but staging binds them.
  - `workspace/release_recheck.rs:50-53` still says `organization_may_release` "isn't read yet", but it is read at `:428`. The review cited the file under its old path, and it moved rather than went away.
- **Security review** before the check is switched on, because the PR adds a credential's read path.

## 5. Questions for the architect

1. **Where should the expected versions live?** *Recommend: the API secret `CONTENT_WORKER_VERSIONS`, set by the owner from the line `deploy-content` prints.* Writing it needs Podster-account access, which no second-account token gives, and there's no route, table or screen to build. A Moderation table with an operator route would need a route, a demo screen and a schema step, and would let any operator session bless a swapped Worker. A KV key on the second account could be rewritten with the tokens under check. The cost is one owner step per content deploy. Forgetting it fails loud, as `worker_version_differs`.
2. **Should the check use a new read token or reuse `CONTENT_SCRIPTS_TOKEN`?** *Recommend: the new `CONTENT_VERSIONS_TOKEN` (Workers Scripts Read).* Reusing the scripts token would work with no owner step. A separate token keeps the edit credential out of the read path and lets the check keep working while the scripts token is rotated or revoked after a suspected leak, which is exactly when the check matters.
3. **When should it run and when should it tell?** *Recommend: every 5 minutes, whether or not a content provider is configured. `differs` is told on the first pass, and `unread` on each failing pass, cleared by the next good one.* Waiting for three failures in a row before telling `unread` would need a counter table, which is a Moderation schema step, and that buys little for at most two rows.
4. **Is a finding alarm enough?** *Recommend: yes for this PR, with a pushed alert owed before production.* Findings are read only through `listTakedownFindings`, and no web view shows them. Before production, an operator email through Cloudflare Email Service when `worker_version_differs` first appears is owed as its own small slice, plus a findings screen once `apps/demo` has one.
