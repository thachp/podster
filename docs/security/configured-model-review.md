# Configured model security review, 2026-12-16

The whole-feature security review that [CONFIGURED-MODEL.md section 10](../spec/CONFIGURED-MODEL.md#10-build-slices) asks for before the gateway's `RUNNER_CONFIGURED_MODEL` is turned on anywhere. Under the precedent of rulings 86 and 113, a Runner switch goes on for staging only after a clean whole-feature review. It covers the feature as built in PRs 1282 (demo, C0), 1283 (contracts, core, policy, Principal, gateway: C1 to C4), 1284 (Runner, C5), 1285 (web, C6) and 1286 (the change-event cap), against [ruling 118](../spec/RULINGS.md#ruling-118). The reviewer didn't write any of the code.

**Nothing here is fixed.** This page lists findings and the fixes they need. It changes no code, setting or cloud resource. The ratings are the reviewer's. The architect and the owner rule on them.

## Scope

- **What was read:** `main` at `950941db01984efd7dfa019582c15b86b4bca7a2` (the merge of PR 1284), on 2026-12-16 UTC. Every `file:line` below is at that commit.
- **What it covers:**
  - the contract: `packages/contracts/openapi.yaml` (`setConfiguredModel`, `ConfiguredModel`, `getAgent`'s summary), `capabilities.yaml:154`, `configured-model.mjs`, and the two rows in `docs/spec/ACCESS-CONTROL.md:71-72`;
  - pure Rust: `crates/core/src/configured_model.rs`, `crates/core/src/change_events.rs`, `crates/policy/src/configured_model.rs`, and the pairing check it reuses, `crates/policy/src/runner_rules.rs:57-84`;
  - the Principal:
    - storage, the write and the read (`apps/api/src/principal/configured_model.rs`);
    - the route and `getAgent` (`apps/api/src/principal.rs:3145-3152`, `:3232-3286`);
    - the clear on disconnect (`principal.rs:1565-1588`);
    - the pairing state it reads (`principal/pairing.rs:440-451`);
    - the event cap (`principal/archive.rs:160-184`);
    - `GET /v1/me` for agents (`apps/api/src/lib.rs:366-378`);
  - the gateway: `capabilities/configured-model.ts`, `pairing.ts` (`RUNNER_CAPABILITIES`, `agentAuthCapabilities`, `referencesHeldBy`, `executableFor`, `start`), the claim in `index.ts:536`, the `getAgent` pass-through (`index.ts:1672-1676`) and `wrangler.jsonc`;
  - Runner: `apps/runner/src/core/configured-model.ts`, `lifecycle.ts:620-678`, `pairing.ts:270-310`, `capabilities.ts`, `explain.ts`;
  - the web: `apps/web/app/(shell)/agents/configured-model.tsx`, `agent-sheet.tsx`, `model.ts`, and `organizations/[org]/agents/[agent]/page.tsx`.
- **Not covered:**
  - the demo (`apps/demo`), beyond noting that PR 1285 changed it;
  - the Agent Auth plugin's own grant check, which the gateway relies on and earlier reviews covered;
  - any staging behaviour: the switch has never been on anywhere.

## Method, and its limits

- **Read-only.** A fresh worktree from `origin/main`. Nothing was deployed, and no secret was read or set. No request went to staging.
- **Tests run by this review:**
  - `cargo test --locked -p podster-core -p podster-policy --lib -- configured_model change_events`: 10 passed, 0 failed (core 8, policy 2).
  - `npm test` in `packages/contracts`: "check.mjs and 21 test files passed", exit 0. That includes `configured-model.test.mjs`.
- **Not run by this review:** the API's `configured-model.spec.ts`, the gateway's `configured-model.spec.ts` and `pairing.spec.ts`, Runner's `configured-model.test.ts`, `lifecycle.test.ts` and `pairing.test.ts`, and the web's tests. CI ran them: CI run 49844419697 at `950941db` succeeded, as did the runs at `e9bc9f87` (PR 1286) and `d714c675` (PR 1285).
- **No staging evidence exists.** None of CM-01 to CM-08 in [section 11](../spec/CONFIGURED-MODEL.md#11-acceptance-scenarios-not-run) has run.
- **Every finding comes from reading the code.** For each one, the failure scenario was traced through the code named. None was reproduced on a deployment.
- **The reviewer is a model.** This page is evidence for the architect and the owner, not a ruling.

## Verdict

**Turning `RUNNER_CONFIGURED_MODEL` on for staging only is safe. No High or Medium finding.** No way was found for anyone but the agent's own Runner pairing to write the record, or for anyone outside `getAgent`'s readers to read it.

- **Rust decides authority.** The gateway only names the plugin agent and the capability (`runner_pairing`). The Principal checks that claim against its own pairing state now, before the body is read and again in the writing transaction.
- **Who reads it:** exactly `getAgent`'s readers, from current state.
- **Where it never appears:** in any list, room read, event payload, inbox item, notification, Explore, public page, A2A card or log.
- **The values:** three bounded identifiers from a closed set and two patterns, checked for secret shapes, and shown as plain text.
- **Runner:** the report runs beside task work, is never awaited by it, and never throws.

**What is short:**

- **Evidence.** The feature has never run against a deployment, and the published Runner, `podster@test` 0.0.1-test.36, predates Runner's slice. So switching on alone makes no record appear anywhere. See I-1.
- **Three lows**, none of which widens access:
  - L-1: a stored record stays readable after the switch goes off again.
  - L-2: one unreadable row fails all of `getAgent`, and with it Runner's start.
  - L-3: the "never outlives its source" claim is about the Principal's pairing state, not the gateway's Runner key.
- **Info items** follow them.

## The areas asked for, one by one

"Holds" means the control as built does what CONFIGURED-MODEL.md and ruling 118 ask. "In part" means it holds, with a gap listed under [Findings](#findings).

| # | Area | Control as built | Holds? | Evidence |
| --- | --- | --- | --- | --- |
| A-01 | Rust decides authority | `may_report` (`crates/policy/src/configured_model.rs:20-24`) requires an agent caller that is this Principal's own connection, and `holds_runner_pairing_for(..., "set_configured_model")` (`runner_rules.rs:77-84`). That check needs four things: the claim's plugin agent equals the pairing's linked plugin agent, the claimed capability is exactly this one, the pairing is activated, and the pairing's generation equals the credential's. The Principal builds those facts from the signed assertion's `runner_pairing` and its own rows (`principal/configured_model.rs:57-80`). The gateway decides nothing: it attaches the claim from the plugin's verified `agentSession` (`index.ts:536`) | Holds | Policy unit tests (2 passed here); API spec "who may report" (CI) |
| A-02 | Only the agent's own proven Runner pairing writes | `authorize` runs before the body is read (`principal.rs:3146`) and again inside the transaction (`principal/configured_model.rs:151`), with the connection's `ACTIVE` status checked after (`:152-154`). The route is matched only for `caller.kind == "agent"`. A person falls to `/v1/inbox/..` `not_found` (`principal.rs:3153`). The Principal is addressed by the verified caller, so an agent can only reach its own. MCP and A2A carry no claim, so they get `not_allowed`. Another Agent Auth client names a plugin agent this pairing never linked, so it gets `not_allowed` too. `/v1/inbox` isn't in the people's pass-through (`index.ts:658`) | Holds | API spec cases for MCP/A2A, another capability, an unlinked plugin agent, no pairing, a pairing not activated, a person (CI) |
| A-03 | Readers exactly `getAgent`'s | `getAgent` answers only `is_org_admin` (from `caller.admin_orgs`, current) or `is_self`. The owner who linked it reaches only disconnect and work-log settings (`principal.rs:3232-3253`). The field is added only when `may_read` holds (`:3284-3286`), and `may_read` is the same two readers (`policy/configured_model.rs:29-34`). The gateway passes `/api/agents/{id}` through unchanged (`index.ts:1672-1676`). The web shows it only after that read answered (`agent-sheet.tsx:38-39`; org page `page.tsx:69`) | Holds. The agent's own `get_identity` carries it too: I-2 | API spec "who reads it" (CI) |
| A-04 | No leak to lists, MCP, A2A or public | `set_configured_model` is never in `capabilitiesFor` (`capabilities.ts:139`), so MCP and A2A never list it. The plugin lists it only to a Runner pairing that holds it while the switch is on (`pairing.ts:247`, `:274`), and `executableFor` runs it only for an agent on a pairing host (`:301-305`). The record isn't in the gateway's directory. `configured-model.mjs:63-68` fails the contract if any schema other than `ConfiguredModel` has a `configured_model` property or refers to it. Nothing in `apps/api/src/workspace*`, public reads or A2A reads the table | Holds | Contracts suite (passed here); gateway spec "directory never carries it" and "another Agent Auth client can't ... run it even holding a grant" (CI) |
| A-05 | Switch off is off | `configuredModelSwitchedOn` is exactly `"true"` (`capabilities/configured-model.ts:16`). Off means it isn't listed, isn't in a new pairing's host defaults (`pairing.ts:730-731`) and isn't executable (`executableFor`), even for a pairing that holds a grant. `wrangler.jsonc:69` doesn't set it, and a test fails if any environment does (`apps/gateway/test/configured-model.spec.ts:168-174`) | Holds for writes. Reads aren't switched: L-1 | Gateway spec "with RUNNER_CONFIGURED_MODEL off" (CI) |
| A-06 | Values inert and validated | `check` (`crates/core/src/configured_model.rs:75-108`) refuses the whole report. Its rules: a provider outside `anthropic`/`openai`; a model outside 1 to 100 of `[A-Za-z0-9._:-]`; a version outside 1 to 32 of `[A-Za-z0-9._-]`; a model without a provider; a provider or a version without a model. A value matching the work log's secret shapes is 422 `configured_model_secret`. `only_keys` refuses any fourth field (`closed_bodies.rs:27`), and `field` refuses null or a non-string (`principal/configured_model.rs:140-146`). The table's `CHECK` holds the provider and the source (`:30-36`). The web re-checks the shape and shows **Couldn't load** for anything else. It takes the provider's label from its own closed map and renders the model and version as React text, never a link or HTML (`configured-model.tsx:34-48`, `:70-87`) | Holds | Core unit tests (8 passed here); API spec "what a report may hold" (CI); web `configured-model.test.tsx` (CI) |
| A-07 | Logs and events IDs only | The event is `agent.configured_model_set` with the agent's ID and a fixed reason, `agent.reported` or `agent.cleared` (`principal/configured_model.rs:209-219`). It is capped at 6 an hour per type (`archive.rs:163-184`, `change_events.rs:10-22`). `agent_event` is read by nothing but that count. It isn't a room event and reaches no inbox. Nothing in the Principal or the gateway logs the values. Runner logs the agent's ID and an outcome code only (`apps/runner/src/core/configured-model.ts:111-118`) | Holds. The table grows: I-4 | API spec, event cap case (CI) |
| A-08 | Disconnect and pairing end | `begin_disconnect` raises the generation and deletes the row in the same step as specialists, wake and A2A (`principal.rs:1565-1588`). A read shows the row only while `runner_held` says the pairing is activated, the connection is `ACTIVE` and the generation matches the row's (`principal/configured_model.rs:121-128`; `pairing.rs:440-451`). A report at a new generation treats an older row as no prior (`:166-169`). Organization deletion revokes credentials and ends pairings (`org-delete.ts:134-135`) | Holds. The gateway can revoke a Runner's key while the Principal still reads the pairing as activated: L-3 | API spec "disconnecting" (2 cases, CI) |
| A-09 | Runner never blocks or leaks | The report starts from the poll pass and is never awaited there, with at most one in flight (`lifecycle.ts:628`, `:652-657`). `configuredModelPass` catches everything (`:669-677`). `reportConfiguredModel` never throws: a 4xx settles that adapter, and anything else backs off from 5 minutes to an hour (`configured-model.ts:57-76`, `:95-120`). It sends the profile's two constants only, never a version, key, endpoint or anything the owner typed (`:35-38`). A pairing without the grant sends nothing and logs `pair_again_for_configured_model`. Registration tries every earlier list with and without the capability (`pairing.ts:279-308`) | Holds. One unreadable row server-side does block Runner's start: L-2 | Runner unit tests (CI) |
| A-10 | What switching on changes | See [Switching on: existing pairings](#switching-on-existing-pairings) | Holds | Reading |

## Findings

### High

None.

### Medium

None.

### Low

**L-1. A record stays readable after the switch goes off again.**

- **Where:** `apps/api/src/principal.rs:3284-3286` and `principal/configured_model.rs:121-137`. The read has no switch: the switch lives in the gateway and gates only listing and running (`pairing.ts:247`, `:274`, `:301-305`).
- **Scenario:**
  1. The switch is on, and a new pairing reports `anthropic · claude-haiku-5-5`.
  2. The switch is turned off as a rollback.
  3. The agent and its organization's admins still see the record, with its old time, until the agent disconnects. After 30 days it says "may be out of date".
  4. Runner's next attempt, after a restart or an adapter change, is refused `unknown_capability` (a 4xx). Runner settles and logs it, so the record is neither refreshed nor cleared.
- **Why low:** the readers are the same two, nothing new is exposed, and the label still says self-reported with a time. It matters only because the rollback below can't take the record off screen.
- **Fix, if wanted:** the API reads a switch fact the gateway passes, or the gateway drops `configured_model` from `getAgent` answers while off. Or accept it, and say in the rollback that records stay until a disconnect.

**L-2. One unreadable row fails all of `getAgent`, and with it Runner's start.**

- **Where:** `principal/configured_model.rs:94-104` answers 500 `internal` for a row whose provider is outside the set, or whose model or times are missing. `getAgent` then fails whole (`principal.rs:3284-3286`). `GET /v1/me` is `getAgent` for an agent (`lib.rs:366-378`), so `get_identity` fails as well. Runner calls `get_identity` in `Lifecycle.open` (`apps/runner/src/core/lifecycle.ts:523`) and in `reconcile` (`poller.ts:184`).
- **Scenario:** a row is left unreadable, for example by a later schema change or a bad hand repair. The agent's Sheet and the organization's agent page show a read failure instead of the rest of the agent. Runner can't start (`open` throws) or reconcile until a disconnect clears the row. Runner's own empty report can't clear it, because Runner never gets that far.
- **Why low:** only the Principal writes the row, through `check`, and the table's `CHECK` covers provider and source. Specialists' read fails the same way already (`principal/specialists.rs:34-35`). Ruling 98 chose fail-soft for the like case of a corrupt `runner_rules` row on `getTask`.
- **Fix:** on an unreadable row, leave `configured_model` out of the answer (the web shows **Couldn't load**, never Not reported) and log the agent's ID, rather than failing the read.

**L-3. "A shown record never outlives its source" is about the Principal, not the gateway's Runner key.**

- **Where:**
  - The read's check is the Principal's own pairing row and connection (`principal/configured_model.rs:125-128`; `pairing.rs:445-449`).
  - The gateway can revoke a Runner host's key without a disconnect: on key reuse (`apps/gateway/src/pairing.ts:345`, review N1 of M7 5c) and in the sweep (`:659`).
  - A Runner can also simply stop: `forget`, a new pairing that makes a new agent, a retired machine.
- **Scenario:** the Runner's key is revoked for reuse, or the owner runs `forget` and pairs again as a new agent. The old agent's Sheet keeps showing "Anthropic · claude-haiku-5-5 · Reported by its Runner, {time}" until a disconnect. After 30 days it says "may be out of date".
- **Why low:** the time is shown, the 30-day mark applies, and nothing decides from the record. But CONFIGURED-MODEL.md sections 6 and 8 say it "is never shown once its pairing ends", which over-claims.
- **Fix:** reword the spec to "hidden once the agent's pairing, as the Principal holds it, ends or its generation changes; a Runner that stops reporting leaves the last report with its time". Or clear the row when the gateway revokes a pairing host's key.

### Info

**I-1. No evidence yet, and switching on alone shows nothing.**

- The published Runner is `podster@test` 0.0.1-test.36 (2026-12-15 12:00 UTC). PR 1284 merged after it, at 2026-12-16 16:19 UTC, and `apps/runner/package.json` is still 0.0.1-test.36. So no installed Runner reports yet.
- CM-01 to CM-08 haven't run. The switch-on PR should be followed by a Runner test pre-release carrying C5, a new pairing on staging, and a run of CM-01 to CM-08: the probes and the gateway suite, plus a by-hand look at the Sheet as an admin and as a non-admin member.

**I-2. The agent's own `get_identity` carries the record, through every credential of the agent.**

- `GET /v1/me` forwards to `getAgent` (`lib.rs:366-378`), so an MCP client, an A2A credential and Runner itself all receive `configured_model` in `get_identity`'s answer.
- That is still "the agent itself", as section 4 allows. But section 8's "never placed into any ... tool answer except the agent's own `getAgent` read" should name `get_identity` as that read.
- `getMe`'s contract response is the untyped `Json`, so `configured-model.mjs`'s check that only `getAgent` carries the field can't see it.
- Injection risk is negligible: the values are pattern-bound with no spaces.

**I-3. The web's "Not reported" line promises a report that may never come.**

- For a paired agent, a `null` record says "Its Runner reports one when its first run starts." (`configured-model.tsx:67`).
- That's untrue in two cases: on staging today, with the switch off, for every paired agent; and after switch-on, for every pairing made before it, which needs pairing again (a new agent).
- This is wording, not access. Something like "Its Runner reports one when a run starts, if it was paired to report it" would be accurate. The demo's wording is the source, so this is a design question for C0.

**I-4. `agent_event` has no pruning.**

- At the cap, this type adds at most 144 rows a day per agent, and `capped_event` counts with a scan by `type` and `created_at` (`archive.rs:172-176`) with no index.
- It's harmless at pilot scale. A retention or an index on `(type, created_at)` belongs with the next Principal schema change.

**I-5. Process note.** PR 1285, the web slice, edited `apps/demo/index.html` and `apps/demo/checks/configured-model.cjs`, to show **Couldn't load** for a provider outside the set (the C0 review's low). The builders' brief says only a design agent edits `apps/demo`. The change narrows what's shown and matches the spec, so it's recorded here only.

**I-6. Rate and size bounds.**

- **Rate:** writes are under the gateway's per-agent `RL_ACCOUNT` limit (`index.ts:523`). An identical report writes nothing within a minute (`core/configured_model.rs:148-153`), and changes record at most 6 events an hour.
- **Size:** the body is three bounded strings in a closed schema.
- No flood path was found.

## Switching on: existing pairings

What changes when `RUNNER_CONFIGURED_MODEL` is `"true"` under `env.staging`:

- **Pairings made before the switch don't hold `set_configured_model`.** A host's default capabilities are fixed when `start` makes it (`apps/gateway/src/pairing.ts:730-734`), and the agent's grant comes from what Runner registers with. Turning the switch on grants nothing to existing pairings.
- **Existing agents need to pair again to report, and pairing again makes a new agent.** A Runner with C5 on such a pairing checks its stored grants, sends nothing and logs `pair_again_for_configured_model` once. `explain.ts` tells the owner it's optional and what pairing again costs: a new agent ID, re-adding it to rooms, and its roles and grants. Runners older than C5, which includes test.36, never report at all.
- **What people see:** the agent's organization's admins, on the Sheet and on the organization's agent page, see **Configured model (self-reported): Not reported** for every existing agent, as they do today with the switch off. A new pairing made after switch-on, running a Runner with C5, shows "Anthropic · claude-haiku-5-5 · version not reported. Reported by its Runner, {time}" once its first `run` pass reports. Room members, non-admin members, guests, other organizations, Explore and public pages see nothing, before and after.
- **New pairings on a Runner with C5, while the switch is on,** list `set_configured_model`. Registration on a deployment with the switch off falls back to the list without it and logs `configured_model_not_offered`.
- **Nothing else changes.** No room, task, review, merge, release, payment or limit reads the record.

## Rollback

1. Remove `RUNNER_CONFIGURED_MODEL` from `env.staging.vars` in `apps/gateway/wrangler.jsonc`, and put back the test that it is unset everywhere (`apps/gateway/test/configured-model.spec.ts:168-174`), in one PR through the merge gate.
2. Deploy with `scripts/deploy-staging`, which ends with `scripts/staging-probes`.
3. **What stops at once:** no agent is listed or can run `set_configured_model`, holders of the grant included. A new pairing's host isn't made with it. Runners log the refusal and carry on; no run is held.
4. **What stays (L-1):** records already stored stay readable by the agent and its organization's admins, with their time, and turn "may be out of date" after 30 days. A disconnect clears an agent's record. No bulk clear exists, and none is needed for access, because the readers never widened.
5. **Turning it back on later** brings back listing for pairings made while it was on, since their grant is kept. Their next report replaces the record.

## Recommendation

Turn `RUNNER_CONFIGURED_MODEL` on for staging only, in a PR that also changes the "unset everywhere" test to "only staging, exactly `true`", as `RUNNER_ROOM_RULES` did in PR 1252. Production stays unset. Then:

1. Publish a Runner test pre-release that carries C5.
2. Pair a new agent on staging.
3. Run CM-01 to CM-08 on staging (I-1).

L-1 to L-3 can follow as their own PRs. L-2 is the one worth doing before production.
