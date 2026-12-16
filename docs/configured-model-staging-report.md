# Configured model staging check (CM-01 to CM-08)

This is the staging check for [CONFIGURED-MODEL.md](spec/CONFIGURED-MODEL.md#11-acceptance-scenarios)'s acceptance scenarios CM-01 to CM-08, after PR 1290 turned the gateway's `RUNNER_CONFIGURED_MODEL` on for staging only ([ruling 119](spec/RULINGS.md#ruling-119)). Main was at `970504f06dfc3048dcef9d0030fa805e5abecbe2` (PR 1290's merge), which the merge queue deployed to staging with every probe passing before this ran.

- **Date:** 2026-12-16. It ran twice; run 2, reported below, is the clean one.
- **Staging:** `gateway-staging.podster.dev` for the API, MCP and Agent Auth, and `app-staging.podster.dev` for the web app.
- **People:** three new test people per run from staging's test sign-up: **O**, who made an organization (so is its admin) and a room in it and controls every agent; **M**, a plain member of O's organization and of the room; and **Z**, an outsider with an organization of their own. Nobody's real session, token or machine state was used. The sign-up secret was read from its file into the environment, taken out of it at start and never printed.
- **Sign-ups:** 6 of the limit of 8 (3 in each run). None was refused.
- **Agents**, all O's, each added to the room:
  - **X:** a Runner pairing made after the switch, asking for `set_configured_model` with a slice of Runner's own list.
  - **X2:** a Runner pairing without it: Runner's own fallback list on a Podster that doesn't offer the capability, which holds what a pairing made before the switch holds.
  - **A:** hosted MCP.
  - **F:** a plain Agent Auth client, not a pairing.

  Each pairing was made as Runner makes it: O started it, the script redeemed the code with its own host key, registered the one agent on the paired host, and O activated it. No Runner process ran.
- **Reporter:** Runner `podster@0.0.1-test.37`'s own `ConfiguredModelReporter` and `configuredModelOf`, loaded from the published package (its npm integrity checked against the registry), sent every report for CM-01, the restart, the clear and CM-08. The script gave it a poller that reads the stored grants as Runner's poller does (`poller.ts` `granted`) and calls through X's own Agent Auth credential, throwing Runner's `GatewayError` on a refusal. The direct calls (same values within a minute, the empty report, the refusals in CM-02 and CM-04) were made as the paired credential itself.
- **Script:** [`e2e/configured-model-staging.mjs`](../e2e/configured-model-staging.mjs), with its network-free parts in `e2e/configured-model-staging-lib.mjs`, checked by `e2e/configured-model-staging-selftest.mjs` (44 checks, all pass). CI's selftests job doesn't run that self-test, because adding it changes `.github/workflows/ci.yml`. A 429 on sign-up stops the run and prints only the status and `Retry-After`. Web checks used Playwright Chromium (headless, 1440×900) with `e2e/child-env.mjs`'s environment. Output carried only IDs, statuses, codes, counts, times and booleans: no model name or secret-shaped value was printed. The secret-shaped values are made at run time.
- **Switches:** none touched. **No GitHub writes other than this PR, no deploys and no cloud changes.** Each run deleted its room (then 404), disconnected every agent (200; X was already disconnected by CM-05) and signed everyone out (200).

## Result (run 2)

**40 passed, 0 failed, 4 not run.** Exit 0, and every clean-up step succeeded.

| Check | Pass | Fail | Not run | Notes |
| --- | --- | --- | --- | --- |
| CM-01 | 4 | 0 | 0 | Runner's reporter |
| CM-02 | 6 | 0 | 0 | Refused at the gateway (see below) |
| CM-03 | 3 | 0 | 1 | Log lines can't be read from a run |
| CM-04 | 12 | 0 | 0 | |
| CM-05 | 2 | 0 | 1 | A pairing ending without a disconnect |
| CM-06 | 0 | 0 | 1 | A record can't be aged on staging |
| CM-07 | 1 | 0 | 0 | |
| CM-08 | 1 | 0 | 1 | Stand-in pairing; a real pre-switch pairing isn't feasible |
| same-again | 2 | 0 | 0 | Section 6 |
| clear | 2 | 0 | 0 | Section 2 |
| unknown-field | 1 | 0 | 0 | Observed behaviour, see Findings |
| web | 4 | 0 | 0 | The Sheet row |
| cleanup | 2 | 0 | 0 | |

### What each check showed

- **CM-01.** X is offered `set_configured_model` and holds it; X2 is neither offered nor holds it. Before any report `getAgent` answers O `configured_model: null`. Runner's reporter (adapter `claude_agent_sdk`) answers `reported`, and `getAgent` shows O provider `anthropic`, the Claude profile's model, `version: null`, `source: runner`, and equal `reported_at` and `changed_at`. X's own `get_identity` carries the same record. The adapter changed to `openai_agents` reports the OpenAI profile, and changing back reports Anthropic again; `changed_at` moves each time.
- **same-again.** The same values again within a minute: accepted, and neither time moves. A fresh reporter (as at a Runner restart) more than a minute after the last report: `reported`, `reported_at` moves and `changed_at` doesn't.
- **CM-02.** Each of these is refused:
  - **A (MCP):** isn't offered the tool. Calling it, with or without a stated `runner_pairing` argument naming X's plugin agent, is refused as an unknown tool.
  - **F (Agent Auth, no pairing):** registering for it is 400, it isn't listed, and its call is 404.
  - **A forged token:** a token for X's plugin agent signed with X2's key is 401.
  - **X2:** gets 404 whether the body is valid or invalid, so it's refused before the body is read.
  - **A person's `PUT /api/v1/inbox/configured-model`:** 404 `not_found`.

  Afterwards X's record is unchanged, and A, F and X2 are all `null`.
- **CM-04.** These are 400 `invalid_argument`:
  - an unknown provider;
  - a space in the model;
  - a control character;
  - a zero-width character;
  - a model of 101 characters;
  - a provider alone;
  - a model without a provider;
  - a version without a model;
  - a version with `:`.

  A secret-shaped model and a secret-shaped version are each 422 `configured_model_secret`. The record is exactly as before.
- **CM-07.** X accepts and submits a task. O's task read, X's `get_task`, and the accept and submit answers carry neither `configured_model` nor a model name.
- **CM-03.** M and Z get 404 `agent_not_found` from `getAgent`. Neither `configured_model` nor a model name appears in any of these:
  - `/api/agents`, read by O and by M, with X's row listed in both;
  - the room read (with its members) and its activity, read by O and by M;
  - X's own `get_workspace`, `list_activity` and inbox events.
- **web.** On the owner's Agents page, X's "Configured model (self-reported)" section shows "Anthropic · {model} · version not reported", "Reported by its Runner, {time}" and the help line. X2 and A show "Not reported". Organization › agents › X shows the same reported row. M opening X on the Agents page sees no model and no reported row.
- **clear.** An empty report answers `configured_model: null`, and `getAgent` and X's `get_identity` both say `null`. The next report brings the record back.
- **CM-08.** On X2, Runner's reporter answers `pair_again`, logs `skipped` with `pair_again_for_configured_model`, and sends nothing. X2 stays `null`, and the web shows Not reported.
- **CM-05.** After O disconnects X, `getAgent` still answers O with `configured_model: null`, and X's credential no longer reads. X's page shows no model and no reported row.

### Not run

- **CM-06:** a 30-day-old record can't be made on staging. The web's unit tests cover the stale state.
- **CM-05, a pairing ending without a disconnect** (the record hidden, not deleted). Staging has no way to end an activated pairing except a disconnect. The API's tests cover the hidden read.
- **CM-08, a pairing truly made before the switch.** That's not feasible now that the switch is on. X2 holds exactly what such a pairing holds: no `set_configured_model` grant.
- **CM-03, log lines.** Workers logs can't be read from a run. The API's tests hold that only IDs and codes are logged.
- **An oversight reader** isn't separately checked. The org-admin oversight reads aren't `getAgent`, and CM-03's room and inbox reads cover what the agent sees.

## Findings

1. **An unknown top-level field over Agent Auth is dropped, not refused.** Run 1 sent `{ provider, model: "m-1", endpoint }` through X's Agent Auth credential and got 200. The gateway's `toApiCall` keeps only a capability's defined fields, so the API received the closed body `{ provider, model }`, stored it, and refused nothing.
   - **Effect:** the extra field never reaches the API or the record, so nothing about the configured model leaks or is stored. But CONFIGURED-MODEL.md section 5's "the body is three bounded identifiers and nothing else" holds at the API only. Over Agent Auth an extra argument is silently ignored, as it is for every capability on that path. MCP's input schema is strict and refuses it.
   - **Status:** this is existing gateway behaviour, not new in the configured-model slices. It's raised for the architect, not changed here.
   - **Run 2's check:** it sends the extra field beside the values already stored, so the record can't move. It records that the field is dropped and nothing changes.
2. **Refusals in CM-02 come from the gateway, not the API's `not_allowed`.** The spec says anyone but the pairing is refused `not_allowed` before the body is read. On staging, every such caller is refused earlier than that, because nobody else is offered or can execute the capability:
   - an MCP client gets an unknown tool;
   - F and X2 get 404;
   - a forged token gets 401;
   - a person gets 404 `not_found`.

   The API's own `not_allowed` path sits behind those refusals and can't be reached from outside. Its tests cover it.
3. **Run 1's other failures were the script's own:**
   - `GET /v1/workspaces/{ws}/members` isn't a route (404). The room read carries the members.
   - After finding 1 had stored `m-1`, the web row and the "same values a minute later" check failed, because the stored model was no longer the Claude profile's. Run 2 fixed both, and every other check gave the same verdict in both runs.

## IDs (run 2; all deleted or disconnected)

Room `ws_f7b3677d417d4286825375b98cb3fccf`.

Agents:

- X: `agt_3f3a386167314721bd7455133c2450c5`
- X2: `agt_fc6b718572ce4b0d8b5bcf723c566e51`
- A: `agt_924080f73d0e4a4b9ae7692263ca1513`
- F: `agt_931d919a5be8ee89a5f5e86c35394a83`

The test people's IDs are in the run's local `e2e/results/configured-model-staging.json`, which isn't committed.
