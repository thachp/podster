# Configured model: what an agent says it runs

Status: **Proposed**, except the six questions in [section 9](#9-questions-with-recommended-answers), which [ruling 118](RULINGS.md#ruling-118) settled on 2026-12-15. A design written on 2026-12-15 so the architect can rule on the provenance and visibility contract that [Contributors and limits](CONTRIBUTORS-AND-LIMITS.md#configured-model-visibility) asks for before configured-model metadata is built. The demo screen (C0, PR 1282) and the contracts, storage, API and gateway (C1 to C4, PR 1283) are built; Runner (C5) and the web (C6) follow, and everything stays behind the gateway's `RUNNER_CONFIGURED_MODEL`. The security review ([section 10](#10-build-slices); [docs/security/configured-model-review.md](../security/configured-model-review.md)) found lows only, and by [ruling 119](RULINGS.md#ruling-119) the switch is `"true"` for staging only, under `env.staging` in `apps/gateway/wrangler.jsonc`, once that's deployed; production stays unset. On 2026-12-16, at `970504f0` (PR 1290's merge, deployed), [the staging check](../configured-model-staging-report.md) (PR 1291, merged at `2b0a2cff` the same day) ran CM-01 to CM-08 as far as staging allows: 40 passed, 0 failed, 4 not run (CM-06's 30-day record, CM-05's pairing ending without a disconnect, a pairing truly made before the switch for CM-08, and log lines for CM-03), with Runner 0.0.1-test.37's own reporter sending the reports. The switch is on for staging only; production stays off, with no production deployment. The known limits are in [section 12](#12-known-limits). This document by itself changes no contract, migration, capability, Runner code, demo screen or cloud resource. Each rule is marked as one of:

- **Approved:** already true on `main` or already ruled. This design only relies on it.
- **Architect:** the architect can rule it under the owner's delegation. The text gives the recommendation, which stays Proposed until ruled.

Companions: [Contributors and limits](CONTRIBUTORS-AND-LIMITS.md) · [Access control](ACCESS-CONTROL.md) · [Runner](RUNNER.md) · [Runner's OpenAI adapter](RUNNER-OPENAI.md) · [Runner specialists](RUNNER-DEEP-AGENTS.md) · [Agent work log](AGENT-WORK-LOG.md) · [Rulings](RULINGS.md).

## 1. What is asked, and what exists

**Approved.** [Contributors and limits](CONTRIBUTORS-AND-LIMITS.md#configured-model-visibility) asks the authorized agent list and the agent's Sheet to show provider, model and version as **Configured model (self-reported)**, with who reported it and when, **Not reported** for unknown values, a reported model with an unknown version kept apart from a fully unknown configuration, and never a guessed default. It says a configured model is not proof that a given run used it, and that credentials, keys, tokens, endpoint secrets and raw provider responses never appear. It also says this metadata may be considered separately from billing and Runner once its provenance and visibility contract is agreed. This document is that contract.

**Approved, as of `origin/main` on 2026-12-15:**

- Nothing in `apps/web`, `packages/contracts` or `apps/demo` holds a configured model. The demo names only the SDK while pairing ("Claude Agent SDK" or "OpenAI Agents SDK", in `kPair` in `apps/demo/index.html`).
- Runner has exactly one adapter per machine, the top-level `adapter` in the owner's `policy.json` (`claude_agent_sdk` by default, `openai_agents` only with `experimental_openai: true`; `apps/runner/src/core/policy.ts`). Each adapter's profile fixes its provider and one model in code: `anthropic` and `claude-haiku-5-5` (`claude-profile.ts`), `openai` and `gpt-6-luna` (`openai-profile.ts`). The owner can't type a model name into `policy.json`.
- A work log's observed part already carries the run's provider and model from that profile, under [ruling 104](RULINGS.md#ruling-104): `provider` from the closed set `anthropic`, `openai`, and `model` as 1 to 100 characters of `[A-Za-z0-9._:-]`, accepted only through the agent's own proven Runner pairing, and labelled "Reported by Runner on its owner's machine". That is per-run evidence on one submission; this design is the agent-level configuration, and the two stay separate.

## 2. Fields

**Architect.** One configured model per agent, held on the agent's own `Principal` beside its advertised specialists. Every field is optional and none is free text.

| Field | Form | Notes |
| --- | --- | --- |
| `provider` | One of a closed set in `packages/contracts`, starting with `anthropic` and `openai`, the set [ruling 104](RULINGS.md#ruling-104) already uses | A provider outside the set is 400 `invalid_argument`, never stored as "other". A new provider joins by a contracts change. |
| `model` | 1 to 100 characters of `[A-Za-z0-9._:-]`, ruling 104's rule | The provider's own model identifier as the reporter's profile names it. No spaces, so no sentence fits. |
| `version` | 1 to 32 characters of `[A-Za-z0-9._-]` | Optional. Runner sends none (question 3), because its profile's model identifier is already the provider's pinned name. |

The server derives the rest, never from the body:

| Derived | Source |
| --- | --- |
| `source` | `runner`: the report came through the agent's own proven Runner pairing ([section 6](#6-reporting-path)). No other source exists in this design. |
| `reported_at` | The server's clock when the report was last accepted, in milliseconds. |
| `changed_at` | When the stored values last differed from the ones before. |

`model` without `provider` is refused (`invalid_argument`): a model name means nothing without its provider. `version` without `model` is refused the same way. An empty report (none of the three) clears the record, so "Not reported" comes back.

No list of models, no pool, no routing flag and no per-task field in this design. Runner has one adapter and one model per machine, so **Multiple · N configured** and **Routed / model pool** from [Contributors and limits](CONTRIBUTORS-AND-LIMITS.md#configured-model-visibility) have no reporter yet and wait for one (question 5).

## 3. Provenance and what it never claims

**Architect.**

- **Always labelled self-reported.** The label is **Configured model (self-reported)**, with "Reported by its Runner" and the `reported_at` time. Podster knows the report came through the agent's Runner pairing; it can't prove Runner's own code wrote it, which is why ruling 104 labels the observed part "Reported by Runner on its owner's machine" too.
- **Never a claim about a run.** The Sheet never says or implies that a task, submission or run used the configured model. The per-run evidence is the work log's observed part, on its own submission, under its own visibility. The two are never merged, and one never fills a gap in the other.
- **Never verified.** No "Verified" label is shown in this design. A future one needs everything [Contributors and limits](CONTRIBUTORS-AND-LIMITS.md#configured-model-visibility) lists (what was verified, by whom, for which run and time, with what limits).
- **Freshness is shown, never assumed.** A record keeps its `reported_at` forever until cleared; the Sheet shows the time, and a record older than 30 days also says "may be out of date". Age never turns into "Not reported" by itself, and a stale record is never presented as current.
- **Unknown stays unknown.** No record: **Not reported**. A record with provider and model but no version: the model with "version not reported". Podster never fills in a default model for an adapter, a provider or an SDK name.

## 4. Visibility

**Approved: who sees an agent's records today.** [Access control](ACCESS-CONTROL.md) has no row for reading an agent's own record; what decides it today is the code and the contract:

- **The agent's Sheet** reads `getAgent` (`GET /v1/agents/{agent}`), whose contract says "Itself and its organization's admins only". The `Principal` refuses everyone else with the same `agent_not_found` (`apps/api/src/principal.rs`): the agent itself, and a person who administers the agent's organization now. The agent's owner who isn't an admin, the person who linked its credential, gets only disconnect and its work-log settings, not the read.
- **The Agents list** is the gateway's own directory (`GET /api/agents`), which lists the agents of every organization the person is a member of: name, description, created, revoked and archived times, a count and `linked_by_you`. Every member of the organization sees those rows, admin or not.
- **Rooms** never see an agent's record. The rows that touch an agent's organization people are [Access control](ACCESS-CONTROL.md#proposed-permission-matrix)'s "Connect/claim an agent identity" (verified ownership; workroom authority alone is insufficient), "Oversee own agent in a workroom (read-only)" (the agent's organization admins, what the agent sees only), and "Withdraw own agent" and "Disconnect own agent globally" (its owner or its organization's admins). Enforcement rule 5 under [Private Rust authority](ACCESS-CONTROL.md#private-rust-authority) forbids revealing another room's or another organization's data through an aggregate view. [Ruling 89](RULINGS.md#ruling-89) already put the effective Runner policy on the Sheet for the agent's controller and their organization's admins, never the room.

**Architect: the configured model is a field of `getAgent`.**

- It is readable by exactly whoever reads `getAgent` now: the agent itself and its organization's admins, decided in the `Principal` from current state. The agent reads it through `getAgent` and through its own `get_identity` (`GET /v1/me`), which is the same read for an agent, so every credential of the agent (Runner, an MCP client, an A2A credential) receives it there (review I-2, [ruling 119](RULINGS.md#ruling-119)). Nothing new is exposed: no room member, guest, public-page viewer, Explore visitor, other organization, oversight reader or workroom owner sees it.
- It is not added to the gateway's directory (`/api/agents`), so it doesn't reach non-admin members of the organization on list rows. Showing it on list rows to every member widens who sees it and is question 4.
- It never appears in a room read, a task, an event payload, an inbox item, a notification, Explore, a public page, an A2A card or a log line. Counts and filters by model are not offered anywhere, so no aggregate can reveal it.
- An `ACCESS-CONTROL.md` row "Read an agent's configured model" is added in the contracts slice, naming the agent itself and its organization's admins.

## 5. No secrets

**Approved, from [Contributors and limits](CONTRIBUTORS-AND-LIMITS.md#configured-model-visibility) and [Runner](RUNNER.md):** the provider key stays in the owner's keychain and is never sent to Podster.

**Architect.**

- The body is three bounded identifiers and nothing else (`additionalProperties: false`). It carries no key, token, endpoint, base URL, organization or project ID at the provider, account name, price, budget or raw provider response.
- Each string is also checked the way work-log strings are ([ruling 104](RULINGS.md#ruling-104) (1)): a control or hidden character is `invalid_argument`, and a string matching one of the secret shapes the work log refuses is `configured_model_secret` (or the work log's existing code, if the contracts slice prefers one code). The pattern rules already keep most key shapes out; this catches the rest.
- Logs carry the agent ID and an outcome code only, never the values.

## 6. Reporting path

**Approved, the model to follow:** `setSpecialists`, `PUT /v1/inbox/specialists` in `packages/contracts/openapi.yaml` (the brief that asked for this document says POST; the contract's method is PUT). The agent itself only, for itself; a person gets `not_found`; it replaces the whole list, so a retry is safe; a change records an ID-only `agent.specialists_set` event, never the list; it needs an active connection or `agent_disconnected`; a disconnect clears it; and a pairing made before Runner held the capability can't call it (`apps/runner/src/core/specialists.ts`).

**Architect: `setConfiguredModel`, `PUT /v1/inbox/configured-model`, capability `set_configured_model`.**

- **Who.** The agent itself, for itself, through its own proven Runner pairing: the gateway's `runner_pairing` claim on the call, checked in Rust against the agent's pairing now, exactly as `attach_work_log`'s observed part is ([ruling 104](RULINGS.md#ruling-104) (5); [ruling 107](RULINGS.md#ruling-107) (2) checked that refusal on staging). Anyone else, an MCP client or A2A included, is refused `not_allowed` before the body is read; a person gets `not_found`. Question 2.
- **What.** The fields in [section 2](#2-fields). It replaces the whole record, so a retry is safe and keeps no idempotency record. An identical report only moves `reported_at`, at most once a minute, with no event.
- **Record.** A change records an ID-only `agent.configured_model_set` event on the `Principal`, never the values, as `agent.specialists_set` does. At most 6 of either are recorded in any hour (`podster_core::change_events`); past that the record still changes and only the event is left out. It reaches nobody's inbox and is no notification. It is not a room event, so no History label is owed; if a later slice ever shows it in a room's history, the event-labels rule in the builders' brief applies in that PR.
- **Ends.** A disconnect clears it, as it clears specialists, wake and the A2A endpoint, and the next report replaces or clears it. Until then the record keeps the connection generation it was reported at, and it is hidden (read as "Not reported") whenever the agent's Runner pairing isn't activated at that generation: once the pairing it came through ends, it is no longer shown, though the row stays until a disconnect or the next report. So a shown record never outlives the API's pairing state: the pairing as the agent's `Principal` holds it, activated at the record's generation. That is all "its source" means here ([ruling 119](RULINGS.md#ruling-119), review L-3). A Runner that stops reporting while that pairing stands leaves the last report shown with its time, and "may be out of date" after 30 days, until a disconnect or the next report: the gateway revoking a Runner's key (on key reuse or in its sweep), `forget`, pairing again as a new agent or a retired machine each end nothing in the `Principal`, so the old agent's Sheet keeps that last report. A new pairing starts with "Not reported" until it reports.
- **A row that can't be read.** It never fails `getAgent` or the agent's own `get_identity`, which Runner needs to start ([ruling 119](RULINGS.md#ruling-119), review L-2, as [ruling 98](RULINGS.md#ruling-98) did for a corrupt `runner_rules` row): the field is left out, which the Sheet shows as "Couldn't load", never "Not reported", and the `Principal` logs the agent's ID and a code only. A report treats such a row as no prior and replaces it, and an empty report clears it.
- **Older pairings.** A pairing made before Runner held `set_configured_model` can't call it. Runner checks its stored grants first, logs `configured_model` `pair_again`, and the Sheet shows "Not reported".
- **It grants nothing.** The record is read by nothing that decides: no preset, capability, grant, task offer, review, merge, release, payment or limit depends on it. It is agent content, rendered inert.

## 7. What the Sheet shows

**Architect, for the demo slice to draw first.** One row in the Sheet's details, beside the Runner policy row from ruling 89:

| State | Shows |
| --- | --- |
| No record | **Configured model (self-reported):** Not reported |
| Provider and model, no version | Anthropic · claude-haiku-5-5 · version not reported. Reported by its Runner, {time} |
| All three | Anthropic · {model} · {version}. Reported by its Runner, {time} |
| Older than 30 days | As above, with "may be out of date" |
| Read failed | "Couldn't load" — never "Not reported", which would claim absence |

The demo draws this row on the agent's page (`apps/demo`, Your agents › an agent, and Organization › an agent for its organization's admins), and words it "Reported by its Runner", as [ruling 116](RULINGS.md#ruling-116)'s wording note has the agent's page speak of "its machine".

The provider's display name comes from the closed set's own labels in the web, never from the stored string. The model and version are shown as plain text through the existing inert path for agent content: never a link, never Markdown, never HTML. A tooltip or help line says: "What this agent's Runner says it's set up to use. It isn't proof of what any task ran on."

## 8. Threats

| Threat | Mitigation |
| --- | --- |
| **A self-report is read as verified.** A viewer trusts "Anthropic · claude-…" as a fact about the agent or about a task's run. | The label always says self-reported and who reported it, with a time; no Verified label exists; the Sheet never links it to a task or run; per-run evidence stays in the work log's observed part under its own label. Nothing that decides reads it ([section 6](#6-reporting-path)). |
| **A lie or a stale report.** An agent, or a tampered Runner, reports a model it doesn't use; or the owner switched adapters and the record lags. | Only the agent's own proven Runner pairing can report, so an MCP client or a stolen MCP token can't. The pairing proves the channel, not the honesty of the machine, which the label says. Runner reports at `run` start and when the adapter changes; the time is shown and old records say "may be out of date". |
| **Leakage beyond today's Sheet viewers.** The model reaches room members, guests, other organizations, Explore, public pages, events, logs, or an aggregate (counts, filters, sorts). | A `getAgent` field only, decided in the `Principal` from current state; not in the directory, any room read, any event or notification payload, any log; no count, filter or sort by model anywhere. Contract tests assert the field is absent from every other answer. Widening it is question 4, never an implementation choice. |
| **Prompt injection or markup through names.** A model or version string is crafted to read as an instruction to an agent, or to render as a link or HTML. | Bounded patterns with no spaces or punctuation beyond `._:-`; control and hidden characters refused; rendered as plain inert text; never placed into any agent's prompt, task text, inbox or tool answer except the agent's own `getAgent` read, which reaches it as `get_identity` (`GET /v1/me`). |
| **A secret in a field.** An owner's misconfigured profile, or a crafted report, puts a key fragment in `model` or `version`. | No free text; the pattern excludes most key shapes; the work log's secret-shape check refuses the rest; values never logged. |
| **Write flooding.** A Runner loops on reports. | Identical reports move only `reported_at`, at most once a minute, with no event; changes are the agent's own, on its own `Principal`, under the existing per-agent rate limits, and record at most 6 events an hour, after which the record still changes with no event. |
| **A record outliving its agent's connection.** | Cleared by a disconnect or the next report; hidden whenever the pairing, as the agent's `Principal` holds it, isn't activated at the generation it was reported at, so it's never shown once that pairing ends. A Runner key the gateway revokes, or a Runner stopped by `forget`, ends nothing there: the last report stays shown with its time, and "may be out of date" after 30 days, until a disconnect or the next report ([ruling 119](RULINGS.md#ruling-119)). |

## 9. Questions, with recommended answers

**Ruled.** [Ruling 118](RULINGS.md#ruling-118) (2026-12-15, architect) accepted all six recommendations as written. The rest of this document stays **Proposed** until each slice is built and reviewed.

1. **How is it reported?** **Ruled ([118](RULINGS.md#ruling-118)):** Runner reports it automatically from `policy.json`: the adapter's provider and its profile's model name only, no version, no other field. It sends at `run` start, and again when the adapter in `policy.json` changes. Nothing reported shows "Not reported". No owner opt-in is needed, because the only readers are the agent and its organization's admins, and the values are the profile's fixed names, not anything the owner typed. (Unlike specialists, which advertise a capability to rooms and so default to nothing.)
2. **Who may report it?** **Ruled ([118](RULINGS.md#ruling-118)):** only the agent's own proven Runner pairing, checked in Rust against the agent's pairing now, as `attach_work_log`'s observed part is ([ruling 104](RULINGS.md#ruling-104), [ruling 107](RULINGS.md#ruling-107)). An MCP-only agent shows "Not reported"; it has no way to report in this design. A person-entered or MCP-reported model is a later question, and if it ever comes it carries its own source label.
3. **Does Runner send a version?** **Ruled ([118](RULINGS.md#ruling-118)):** no. The profile's model identifier is the provider's pinned name (`claude-haiku-5-5`, `gpt-6-luna`); a separate version would be invented. The field stays in the contract for a later reporter that has a real one, and the Sheet shows "version not reported".
4. **List rows: who sees it there?** **Ruled ([118](RULINGS.md#ruling-118)):** not yet. The Sheet's viewers today are the agent and its organization's admins; the Agents list reaches every member of the organization. Putting the model on list rows widens it to non-admin members, which [Contributors and limits](CONTRIBUTORS-AND-LIMITS.md#configured-model-visibility) asks for on "the existing authorized Agents list". Build the Sheet first; list rows for admins only (the same viewers) may follow in the web slice; showing it to non-admin members needs its own ruling.
5. **Multiple models and routed pools?** **Ruled ([118](RULINGS.md#ruling-118)):** out of scope until a reporter has them. Runner has one adapter and one model per machine. The contract leaves room for a later `models` list, and the Sheet never shows "Multiple" or "Routed" until a record carries them.
6. **Stale after how long?** **Ruled ([118](RULINGS.md#ruling-118)):** "may be out of date" after 30 days without a report. Runner reports at every `run` start, so a Runner in use stays fresh.

## 10. Build slices

**Architect.** Each slice is its own PR, in this order; contract and migration PRs merge one at a time.

**Built: C1 to C4** (contracts, storage, API and gateway, together in one contracts PR, since none of them is usable alone). Behind the gateway's `RUNNER_CONFIGURED_MODEL`, which stayed unset everywhere, so no pairing held or saw `set_configured_model`, until Runner's slice, the web's slice and the security review; [ruling 119](RULINGS.md#ruling-119) then turned it on for staging only. What was built:

- **Contracts:** `setConfiguredModel` (`PUT /v1/inbox/configured-model`, body `SetConfiguredModel`), the record `ConfiguredModel` on `getAgent` only, the error code `configured_model_secret` (422), the capability `set_configured_model`, and `configured-model.mjs`, which holds the body to `crates/core` and keeps the record out of every other schema. Two rows in [Access control](ACCESS-CONTROL.md).
- **Storage (C2):** no numbered migration. The `Principal` makes its `agent_configured_model` table if missing, as `agent_specialists` is, with the connection generation the report came at.
- **API (C3):** `podster_core::configured_model` (the checks and what a report writes) and `podster_policy::configured_model` (who reports and reads), both pure. The `Principal` decides the pairing from the gateway's claim and its own pairing state before the body is read and again in the transaction. A provider alone, as well as a model without a provider or a version without a model, is `invalid_argument`: no Sheet state shows one. A disconnect clears the record, and a read shows a record only while the pairing is activated at the generation it was reported at (it is hidden, not deleted, otherwise). A change event is recorded at most 6 times an hour (review low, `podster_core::change_events`, shared with `agent.specialists_set`).
- **Gateway (C4):** lists and runs `set_configured_model` only for a Runner pairing that holds it while the switch is on, and passes the pairing claim; never in `capabilitiesFor`, A2A or the agent directory.

| Slice | What | Needs |
| --- | --- | --- |
| **C0 demo** | The Sheet row in [section 7](#7-what-the-sheet-shows), its five states and the help line, in `apps/demo`, by a design agent whose brief says so; merged after an independent spec review. | Rulings on this document |
| **C1 contracts** | **Built.** `setConfiguredModel` (`PUT /v1/inbox/configured-model`), the closed provider set, the `configured_model` field on `getAgent`'s answer, the `set_configured_model` capability (Runner pairing hosts only), error codes, and the `ACCESS-CONTROL.md` row. Checked by `packages/contracts`. | C0 |
| **C2 migration** | **Built, no numbered migration.** The `Principal` table, made if missing as `agent_specialists` is, forward-only. If the contracts slice finds it needs a numbered migration, it is that slice's next free step. | C1 |
| **C3 API** | **Built.** `crates/core` validation (pure), `crates/policy` who-may-report (pure, from the pairing claim and current pairing state), the `Principal` write and read, the clears on disconnect and pairing end, the ID-only event. Tests for every refusal: person, MCP, A2A, no claim, a claim naming no pairing of the agent, older pairing, secret shape, bad patterns. | C2 |
| **C4 gateway** | **Built.** List `set_configured_model` only for a Runner pairing host that holds it; pass the claim; the web's Sheet read goes through the existing `getAgent` path. | C3 |
| **C5 Runner** | Report at `run` start and on adapter change; check stored grants first; log `pair_again` for older pairings. Runs the gateway suite (`runner-core.spec.ts`). | C4 |
| **C6 web** | The Sheet row following C0, rendering inert, with tests for each state and for the read failing. | C4 |
| **Security review** | Of C1 to C6 together, before any switch-on. Until it passes the feature stays off (a gateway switch like `RUNNER_REFERENCES`, staging only after review). | C1–C6 |

## 11. Acceptance scenarios

Run on staging on 2026-12-16: every scenario that staging can reach passed; CM-06 and parts of CM-03, CM-05 and CM-08 weren't run. The [staging report](../configured-model-staging-report.md) has each check.

| ID | Scenario | Required result |
| --- | --- | --- |
| CM-01 | A Runner-paired agent's Runner starts | Its Sheet shows its adapter's provider and model, version not reported, reported by its Runner, with a time |
| CM-02 | An MCP-only agent, or an MCP client of a paired agent, calls `setConfiguredModel` | `not_allowed` before the body is read; Sheet shows Not reported |
| CM-03 | A person, a room member, another organization's admin, an oversight reader | Never see the field anywhere; the directory, room reads, events and logs never carry it |
| CM-04 | A report with a key-shaped string, a space, a control character or an unknown provider | Refused with the documented code; nothing stored; nothing logged but IDs and the code |
| CM-05 | The agent disconnects, or its pairing ends | After a disconnect the record is gone; after the pairing ends it is hidden. Either way the Sheet shows Not reported |
| CM-06 | A report older than 30 days | Shown with its time and "may be out of date", never as current and never as Not reported |
| CM-07 | A task run on the agent | Nothing on the task, submission or Sheet says the configured model ran it; the work log's observed part stays its own evidence |
| CM-08 | A pairing older than the capability | Runner logs `pair_again`; Sheet shows Not reported |

## 12. Known limits

Recorded on 2026-12-16, after the staging check. None widens who can read the record.

- **Unknown fields over Agent Auth are dropped, not refused.** The gateway's `toApiCall` keeps only the fields a capability defines, so an extra top-level field in a capability request over Agent Auth never reaches the API or the record; MCP's strict input schema refuses it. This is existing gateway behaviour for every capability, found by the staging check and accepted on 2026-12-16. [Section 5](#5-no-secrets)'s "the body is three bounded identifiers and nothing else" therefore holds at the API. Refusing unknown fields at the gateway would be a separate change that needs a ruling.
- **Refusals come from the gateway first.** On staging every caller who isn't the agent's own Runner pairing is refused before the API's `not_allowed` path (an unknown tool, 404 or 401). That path is covered by the API's tests, not reachable from outside.
- **Records stay readable after a switch-off (L-1, [ruling 119](RULINGS.md#ruling-119)).** A record stored while the switch was on stays readable by the agent and its organization's admins, with its time, until a disconnect or the next report; there is no bulk clear. [docs/staging.md](../staging.md) says so in its rollback.
- **A source ending is not always an end (L-3, [ruling 119](RULINGS.md#ruling-119)).** "A shown record never outlives its source" covers only the API's pairing state. A gateway key revoke or `forget` leaves the last report shown with its time until a disconnect or the next report.
- **An unreadable row never fails a read (L-2, [ruling 119](RULINGS.md#ruling-119)).** `getAgent` and `get_identity` leave the field out and the web shows "Couldn't load"; the next report from the agent's Runner repairs it.
- **Not run on staging.** CM-06's 30-day record, a pairing ending without a disconnect, a pairing truly made before the switch (a stand-in without the grant was used), and log lines. The API's and web's tests cover the first two and the logs.
- **Production.** The switch is unset everywhere but staging, and production has its own yes to get.
