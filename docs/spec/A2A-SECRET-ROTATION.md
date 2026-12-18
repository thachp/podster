# A2A signing secret rotation with an overlap

Status: **Accepted** for its four recommendations ([ruling 124](RULINGS.md#ruling-124), 2026-12-18), and built. The follow-up that [ruling 122](RULINGS.md) question 4 deferred: give the A2A endpoint's **signing secret** the same kind of overlap that [A2A token rotation](A2A-TOKEN-ROTATION.md) gives the bearer token. Written 2026-12-18 against `origin/main` at `247ba1c5`, with PR 1300 (the token build, open at `dc1ee555`) read as the base it would build on.

**As built (ruling 124).** Sections 2 and 3 are built as written, with these details settled in the build:

- **Sealed.** The staged secret is sealed, as ruling 124 asks, under the token's key and its own binding (`podster-a2a-secret-next:{agent}:{version}:{seq}`), in `next_secret_sealed` rather than a plain `next_signing_secret` column. So staging needs the sealing key, as staging a token does, or `503 token_storage_unavailable`; a staged secret that can't be opened is left out of the claim, isn't challenged under, and can't be promoted. The current secret stays as it is, since it signs every send.
- **The constant.** `NEXT_TOKEN_OVERLAP_MS` is renamed `NEXT_CREDENTIAL_OVERLAP_MS` and shared; still 7 days.
- **The report.** `accepted` is `next_secret` for the secret's resend, beside the token's `next`; it counts only if the claim's `secret_seq` and `next_secret_seq` are both the ones in force. A report naming an old `secret_seq` counts for nothing; one naming none counts as before.
- **Refusals.** `next_secret: null` changes nothing. `next_token: null` together with `next_secret` is `400` too, since it names a token rotation. A next secret's `promote` or `withdraw` with nothing staged is `400`, unlike a token's withdraw.
- **Nudge endpoints.** A 2xx to a nudge resent under the staged secret counts as a success and promotes nothing; the first one is recorded (`next_secret_answered_at`) and a read shows `next_secret_answering: true`, so a rotation that still needs `verify` before it lapses at 7 days isn't silent. The staged secret has its own challenge count (`next_secret_verify_attempts`, 5 per secret), within the agent's unchanged hourly cap of 10; the current secret's count is never reset by staging, withdrawing or expiry, and a proved promotion carries the staged count over. A verified endpoint is challenged again only while a secret is staged; a wrong proof leaves the current secret verified and the staged one waiting. A staged secret promoted **by hand** on a nudge endpoint is new and unproved, so it clears the proof and the opt-in, as `rotate_secret` does.
- **Reads.** `next_secret_state` is `none`, `staged` or `unreadable` (its seal no longer opens, as after a key change: it isn't sent or challenged under, so an unverified endpoint still proves its current secret); `next_secret_expires_at` is null unless staged.
- **The audit.** `secret_promoted` from a proof names the person or agent who asked for the verify as `actor_id`; Podster's own promotions, expiries and deletes name none.
- No web control yet: it waits for an `apps/demo` screen.

Companions: [ADR 0007](../adr/0007-a2a.md#outbound-offers-to-a-registered-endpoint) · [A2A token rotation](A2A-TOKEN-ROTATION.md) · [A2A profile](A2A-PROFILE.md) · [Runner](RUNNER.md).

**Which way the secret goes.** Podster makes the secret, shows it once to whoever set the endpoint, and signs every outbound request with it. The agent's endpoint checks the signature. Podster never checks a signature from the endpoint, except a nudge endpoint's proof of control. Wake's secret is a separate one and is out of scope.

## 1. What exists today

- **Made.** `new_secret()` builds `a2asec_` plus two random UUIDs (`apps/api/src/principal/a2a_endpoint.rs:277-283`). `decide_set` makes a new one whenever the version moves, or when `rotate_secret: true` is set for the same URL, which keeps the version (`crates/egress/src/endpoint.rs:68-91`; nudge's `decide_set_for`, `crates/egress/src/nudge.rs:137`).
- **Shown.** Once, in the `PUT` answer (`a2a_endpoint.rs:395-397`). No read, event or log shows it.
- **Stored.** As is, in `a2a_endpoint.signing_secret` in the agent's Principal (`a2a_endpoint.rs:31`). It isn't sealed like the token, because it is an HMAC key Podster uses on every send.
- **Used to sign.** `podster_egress::sign` is HMAC-SHA256 over `{t}.{body}` and gives `t=<seconds>,v1=<hex>` (`crates/egress/src/lib.rs:113-127`). `rpc_bounded` sets it as `x-podster-signature` (`apps/api/src/a2a_out.rs:175`, `:183`). Offers, read-backs, cancels, nudges and the nudge challenge all take the secret from the claim or from `verify_begin` (`a2a_endpoint.rs:475`, `:576`). A nudge endpoint's proof is HMAC under the same secret (`a2a_endpoint.rs:594-598`; ADR 0007 line 245).
- **Rotated.** `rotate_secret` replaces it in the same row at once (`a2a_endpoint.rs:305-309`, `:352-357`). Any new secret clears the nudge proof and the owner's opt-in (`a2a_endpoint.rs:390-393`; ADR 0007 line 247). A delete or disconnect blanks it (`a2a_endpoint.rs:401-410`).
- **The one verifier we ship.** Runner's nudge listener accepts exactly `^t=(\d{1,12}),v1=([0-9a-f]{64})$` (`apps/runner/src/core/nudge.ts:57`). It refuses anything else, and a bad signature, with a bare 401 before parsing (`nudge.ts:104-112`, `:294-295`). Runner asks for `rotate_secret` only when it holds no secret for the version Podster reports (`nudge.ts:381-383`).
- **What breaks.** An endpoint that checks signatures holds one secret. From the moment of the `PUT`, Podster signs with the new secret, and the endpoint refuses each request until it's given that secret. Three refusals in a row switch the endpoint off (`MAX_ENDPOINT_FAILURES`, `endpoint.rs:21`). Offers wait in the queue's retries, and a nudge endpoint also loses its proof and opt-in. Claims made just before the `PUT` still sign with the old secret for up to one send timeout.

## 2. Proposal

**Option (a): sign with both secrets during the overlap.** Podster would send two signatures. The A2A profile doesn't govern `X-Podster-Signature`: it is Podster's own header, not an A2A security scheme (ADR 0007 line 274), so either form is ours to choose. Each form has a problem:
- **Two `v1=` entries in one header** break Runner today. Its strict pattern refuses the header, so every request gets a 401 as soon as a rotation starts. Any third-party verifier that copied the documented `t=…,v1=…` form exactly would break in the same way.
- **A second header** (`X-Podster-Signature-Next`) is safe for a verifier that ignores unknown headers, but it helps only after the verifier's code changes to read it. Podster also can't tell when the endpoint has switched. The overlap could only end by an explicit promote or by expiry, and promoting on expiry would break any endpoint that hadn't switched.

**Option (b): a staged secret, re-signed and resent on 401 or 403.** This works like the token. **Recommended.** It needs no change to any verifier: the endpoint swaps its one secret whenever it likes. It reuses PR 1300's resend path, claim, report and audit. A 2xx to the resend is the signal that the endpoint has switched.

The recommended design:

- **Stage.** `next_secret: "stage"` on the same URL makes a second secret and returns it **once**, as `next_signing_secret`. The current secret keeps signing. Staging again replaces the staged secret, shows the new one once, and moves `next_secret_seq`. There are at most **two** secrets: the current one and one staged.
- **Send.** Podster signs with the current secret. If the endpoint answers **401 or 403** and a secret is staged, the consumer signs the same body again under the staged secret, with a fresh `t`, and resends it once. A 2xx to the resend **promotes** the staged secret, and the old one is deleted in the same Principal transaction. Any other answer is handled as today. Because the resend has a different digest, a replay cache like Runner's doesn't refuse it.
- **Explicit promote and withdraw.** `next_secret: "promote"` serves an endpoint that already accepts both secrets, or one whose refusal isn't a 401 or 403. `next_secret: "withdraw"` drops the staged secret.
- **Expiry.** It reuses `NEXT_TOKEN_OVERLAP_MS` (7 days) from PR 1300. A staged secret that isn't promoted in time is **dropped**, never promoted. Expiry is applied lazily, as for the token.
- **Immediate rotation stays.** `rotate_secret: true` still replaces the secret at once, for a lost secret, where an overlap can't help. It also drops any staged secret (reason `replaced`).
- **Nudge endpoints.** A 2xx doesn't prove control, so a nudge endpoint's staged secret is promoted only by a **proof**. During the overlap, `verify` sends its challenge signed under the staged secret and checks the proof under it. A good proof promotes the staged secret and records `verified_at`. The owner's opt-in is kept, because the URL and version don't move (Q3). Nudges keep flowing under the current secret until then.
- **Who may rotate.** Unchanged: the agent through its recorded linker, or an admin of its organization. The Principal decides from current state in the transaction that writes, and the gateway only translates.
- **Audit and logs.** The audit is ID-only, in PR 1300's `a2a_token_audit`, with new types `secret_next_set`, `secret_promoted` and `secret_next_dropped`, and that table's reasons plus `proved`. Log lines are `a2a.secret_promoted` and `a2a.secret_next_dropped`, with the agent ID, version and reason only. No secret appears in a read, an event, the inbox or a log, and no room event is added.
- **Where the rule lives.** The pure decisions go in `crates/egress/src/endpoint.rs`, beside PR 1300's `decide_next` and `decide_token_report`. They are generalized to a credential kind (token or secret), and the Principal only applies them.

## 3. Contracts, schema, tests and failure cases

- **Contract** (`packages/contracts/openapi.yaml`, both `PUT` bodies, at `:694` and `:2300` on main): add `next_secret` (`stage`, `promote` or `withdraw`), and `next_signing_secret` to the answer. Both `GET`s gain `next_secret_state` (`none` or `staged`) and `next_secret_expires_at`. The following are refused with `400 invalid_argument`: `next_secret` together with a new URL, a `delivery` change, `rotate_secret`, `next_token` or `promote_next`; and `promote` or `withdraw` with nothing staged. Staging a secret while a token is staged, or the reverse, is refused with `409 rotation_pending` (Q2). There is no new route or capability. The `set_a2a_endpoint` and `verify_a2a_endpoint` descriptions change in `apps/gateway/src/capabilities.ts`, so the PR runs e2e run-local.
- **Schema.** Principal columns are added only if missing, never dropped, as PR 1300 adds its own: `next_signing_secret TEXT`, `secret_seq` and `next_secret_seq` (`INTEGER NOT NULL DEFAULT 0`, only going up), `next_secret_set_at` and `next_secret_expires_at`. The claim and report carry `secret_seq` and `next_secret_seq`, and the report's `accepted` names the slot. This is a contract change, so the PR **merges alone, after PR 1300 and the operator-alerts PR**.
- **Tests.**
  - `crates/egress` unit tests: stage, promote, expiry and report decisions for the secret kind.
  - `apps/api/test/a2a-endpoint.spec.ts`: stage, shown once, read, withdraw, expiry, `rotate_secret` during the overlap, URL change, delete and disconnect.
  - `a2a-outbound.spec.ts`: a fake endpoint that checks the signature under one given secret. The cases are one offer with two requests and then promotion; both refused, which counts as one failure; a 500 that isn't resent; and a stale report that doesn't promote.
  - `a2a-nudge.spec.ts`: a proof under the staged secret promotes it and keeps the opt-in; a 2xx nudge doesn't promote.
  - The gateway capability test and contracts `npm test`.
  - Runner isn't changed. Its existing 401 already fits.
- **Failure cases.**
  - *A verifier that rejects unknown headers or extra entries.* Option (b) adds no header and keeps the documented form, so nothing changes for it. This is the main reason against (a).
  - *A verifier that refuses a bad signature with something other than 401 or 403.* It gets no resend, and its failures count as today. The description tells it to answer 401, or to use `promote`.
  - *A token problem while only the secret is staged.* The resend is also refused, and that counts as one failure.
  - *Rotating twice.* The second staging replaces the first secret and moves `next_secret_seq`, so a send still holding the first staged secret can't promote it.
  - *The endpoint changes during the overlap.* A new URL or `delivery` is a new version, so the staged secret is dropped (`url_changed`), and reports pinned to the old version are ignored, as `decide_report` does today. Delete, disconnect, revoke and the setter leaving blank both secrets.
  - *An in-flight claim after promotion.* It still signs with the retired secret for at most one send timeout. Its report carries an old `secret_seq` and doesn't count.

## 4. Questions for the architect

1. **Option.** Recommended: **(b)**, a staged secret that is re-signed and resent once on 401 or 403, with explicit promote and withdraw. Option (a) breaks Runner's strict parser, or needs every verifier to change code.
2. **Token and secret staged together.** Recommended: **one staged rotation at a time** (`409 rotation_pending`). With both staged, a resend can't tell which one the endpoint switched. Rotating them one after the other costs only time.
3. **Nudge opt-in on a proved rotation.** Recommended: **keep the opt-in** when a proof under the staged secret promotes it. The URL and version don't change, and control is proved again. This narrows ADR 0007's "any new signing secret clears the proof and the opt-in" to immediate `rotate_secret` and new registrations.
4. **Overlap length.** Recommended: **reuse `NEXT_TOKEN_OVERLAP_MS` (7 days)**, renamed `NEXT_CREDENTIAL_OVERLAP_MS` in the same PR, with no figure of its own.
