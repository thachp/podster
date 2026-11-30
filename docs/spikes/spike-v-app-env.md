# Spike V: app variables and secrets on a dispatch namespace

**For the architect, as evidence for [App variables and secrets](../spec/APP-ENV.md), section 12 step 1.** Run on 2026-11-30 against `main` at `2245e6e4b160bfaa27a9988f84beae1de74ddcfd`. It recommends at the end; APP-ENV.md itself isn't changed here.

## What was run

- **Where:** the second Cloudflare account's dispatch namespace (named in the owner's file for this spike), with the token the owner made for this spike (Account · Workers Scripts · Edit, that account only, 7-day TTL). The token, the account ID and the namespace's name were read from the owner's files into memory and sent only to `api.cloudflare.com`; none is on a command line, in a log or here.
- **The runner:** [`spikes/spike-v/spike.mjs`](../../spikes/spike-v/spike.mjs), `run` from 20:41:14 to 20:41:45 UTC and `followup` from 20:42:07 to 20:42:31 UTC. Its redacted output is in [`spikes/spike-v/results/`](../../spikes/spike-v/results/). Every line passes a redactor (token, account, namespace, 32-hex IDs, JWTs, every secret value it generated); a grep of both logs for the three real values and for any unredacted fake secret found none.
- **What it wrote:** four throwaway scripts, `spike-v-a`, `spike-v-b`, `spike-v-c`, `spike-v-d`, each written the way `apps/api/src/content_provider/upload.rs` writes a release with code: an assets upload session for one static file, its bucket, then `PUT …/scripts/<name>?excludeScript=true&bindings_inherit=strict` with one `metadata` part (`assets: {config: ASSETS_CONFIG, jwt: <completion token>}`, `bindings`, `compatibility_date: 2026-11-01`, no flags, `main_module`) and one module part. A guard in the runner refuses any non-`GET` that isn't to a `spike-v-*` script or the assets upload. Every value was fake (`not-a-real-secret-<random hex>`, or filler). No other script in the namespace was written, read by name or deleted; the namespace held 3 other scripts before and after.
- **Not touched:** DNS, routes, namespace settings, the content and outbound Workers, the content Worker's serve KV, any Worker's secrets, the staging account. No request was sent to any spike script.

## Answers

### 1. Does an upload with a completion token take inline `plain_text` and `secret_text`? **Yes.**

`spike-v-a` written with `[{plain_text SPIKE_PLAIN}, {secret_text SPIKE_SECRET}]`: `200`, `success: true`, `result.id` the script's name, so `write_script`'s existing check (`names_script`) holds. The completion token came from the one bucket; later writes to the same name got an empty bucket list and the session token served as the completion token, as `upload.rs` expects.

### 2. What does the bindings read give back? **Names and types; a secret's text never.**

`GET …/scripts/spike-v-a/bindings`: `200`, two entries. `plain_text` has keys `name, text, type` and its `text` equals what was sent, so rule 3(b)'s hash of a plain value can be checked from this read. `secret_text` has keys `name, type` only, no `text`. `GET …/settings` gives the same two entries with the same keys. `GET …/secrets` (in the follow-up) lists names and types only.

### 3. Does a later write with a different set carry nothing over? **No: a secret carries over.** Plain values don't.

| Write after `SPIKE_SECRET` was set | Bindings read after |
| --- | --- |
| strict, `[plain_text SPIKE_PLAIN_B]` | `SPIKE_PLAIN_B`, **`SPIKE_SECRET`** |
| no `bindings_inherit`, `[plain_text SPIKE_PLAIN_C]` | `SPIKE_PLAIN_C`, **`SPIKE_SECRET`** |
| strict, `[inherit SPIKE_GONE]` | **`SPIKE_SECRET`** (write `200`; see below) |
| strict, `keep_bindings: []` | `SPIKE_PLAIN`, **`SPIKE_SECRET`** |
| strict, `keep_bindings: ["plain_text"]` | `SPIKE_PLAIN`, **`SPIKE_SECRET`** |
| no query string at all | `SPIKE_PLAIN`, **`SPIKE_SECRET`** |
| secret set by the separate `PUT …/secrets`, then a strict write without it | both secrets still there |

So every `plain_text` the write doesn't name is dropped, but **a `secret_text` outlives every script write that doesn't name it**, with or without `bindings_inherit=strict` and whatever `keep_bindings` says. What removed one:

- `DELETE …/scripts/<name>/secrets/SPIKE_SECRET`: `200`, then the secrets list and the bindings read were both empty.
- Deleting the script (`?force=true`) and writing it again under the same name: only the new write's bindings.
- Naming it again replaces it: a write with `secret_text SPIKE_PLAIN` over a `plain_text SPIKE_PLAIN` read back as `secret_text`.

**What `bindings_inherit=strict` is for**, per Cloudflare's API reference: it makes an upload fail with 10057 when an `inherit`-type binding can't be resolved, instead of dropping it silently. It doesn't govern secrets. In this run a strict write with `{"type":"inherit","name":"SPIKE_GONE"}` was still `200` and the binding was simply absent; the documented 10057 wasn't seen. Podster writes no `inherit` binding, so this changes nothing in Podster, but `strict` shouldn't be read as "nothing carries over".

### 4. Count and size limits. **Checked, by documentation and by probing.**

- **Per value: 5120 bytes of UTF-8, plain and secret alike.** 5000 and 5120 bytes taken; 5121 refused, `400`, code `10054` ("Text binding … is too large"). 2560 two-byte characters (5120 bytes) taken, 2561 (5122 bytes) refused, so it counts bytes. Docs: "5 KB".
- **Count: 64 variables per script, plain and secret together, on this account.** 64 taken (read back 64 entries); 65 and 128 refused, `400`, code `10055`, whose message says the account is on **Workers Free**'s limit of 64 "(secrets + text)" and that Workers Paid raises it to 128. Docs: 64 Free, 128 Paid, one pool. The second account is not on Workers Paid (the staging account is).
- **Together:** 64 values of 5120 bytes (metadata 331,518 bytes) taken. The documented ceiling is the 64 MiB script size; no separate metadata limit is documented, and none was hit.
- The Workers for Platforms limits page names no variable, secret or binding limit of its own.

### 5. Does the namespace's outbound Worker still see every `fetch`? **Not checked.**

A namespace script is reachable only through the content Worker, which dispatches only to a script named by a serve entry in its KV. Writing one needs a token for that KV and is a write to a live Podster store, which the brief rules out; namespace scripts have no `workers.dev` address and the brief rules out routes. `scripts/staging-probes` doesn't probe the content domain, and `scripts/content-probes`, which does, asks only random hosts with no serve entry, so it reaches the content Worker's own 404 and never a namespace script. So no request reached a spike script. **By documentation only:** an outbound Worker intercepts "requests made with the global fetch() of a user Worker", and what it doesn't see is service bindings and other resource bindings (R2, KV, Hyperdrive, mTLS, Durable Objects). `plain_text` and `secret_text` are values, not bindings that send anything, so they open no path around it. Outbound is configured on the dispatching Worker's binding (`APPS`'s `outbound`), not on the user script, so nothing in a script's metadata can change it.

### 6. Does anything here bill separately? **No, by documentation; nothing billed was made.**

Workers for Platforms bills a monthly fee, requests, CPU time and scripts past 1000; bindings, variables and secrets aren't on the pricing page. The run kept at most 2 extra scripts at a time beside 3, sent no request to any of them, and created no KV, D1, R2 or other resource. The account's invoice wasn't read.

### Cleanup. **Every spike script is deleted.**

Each of the four was deleted with `?force=true` (`200`), then read by name (`404`, code 10007 "This Worker does not exist"), and the namespace's list was read after each run: no `spike-v-*` script, the same 3 others.

## What this means for APP-ENV.md's stage 4

- **Keep inline `secret_text` in the upload metadata.** It works with a completion token, the script and its secrets are one write, and nothing about it needs the separate secrets call.
- **But a release's script must never be written over a script that held another secret set.** Since a secret outlives any write that doesn't name it, the guarantee that a script holds exactly the room's list rests on each release having its own script name, which it already does. A retry of the same release rewrites the same set (same `env_version`), so it's safe. Anything that rewrites an existing script with a *different* set (a future in-place update, a reused name) must first delete the removed secrets through `DELETE …/secrets/<name>` or delete the script. Rule 3(b) already treats a leftover secret as foreign, which would catch it; the design should say that's expected, not only defensive.
- **Don't rely on `bindings_inherit=strict` or `keep_bindings` to clear anything.** The section 4 sentence that says `bindings_inherit=strict` carries nothing over should be corrected: it's true for `plain_text`, false for `secret_text`.
- **Limits to adopt:** the architect's 4 KiB a value sits under the platform's 5120 bytes, counted the same way (UTF-8 bytes), so keep it. 32 variables per app plus `STORE` (33) sits under the **64** this account allows; the platform's 128 applies only on Workers Paid, so don't raise the app limit above 63 unless the second account moves to Paid. The 64 KiB total is far under anything the platform enforces.
- **The bindings read is enough for rule 3(b):** names and types for both, the text for `plain_text` to check against its hash, never a secret's value.
- **Still owed:** the outbound check through the content Worker with a script that carries secrets, which needs a serve entry and so the owner's yes for a write to the content Worker's KV (or a run in a test namespace with its own dispatcher).
