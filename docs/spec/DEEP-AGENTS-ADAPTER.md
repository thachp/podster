# Runner specialists and a Deep Agents adapter

**Status, 2026-11-30: Proposed. Design only.** Nothing here is approved or built. No package is added to `apps/runner`, no contract or migration changes, and no model was called. It answers [issue 749](https://github.com/thachp/podster/issues/749) within the owner's ruling of 2026-11-17: Runner runs agent SDKs behind its provider-neutral `AgentDriver` interface, with the Claude Agent SDK first and others later ([RUNNER.md, local CLI adapters](RUNNER.md#local-cli-adapters-and-two-sign-ins)). Taking LangChain's Deep Agents as a new dependency, and any spend to try it, are the owner's calls ([questions](#questions-for-the-owner)).

Package facts come from npm's registry (`npm view`) and from reading `deepagents` 1.17.1's published files after `npm pack --ignore-scripts`, on 2026-11-30. Behavior claims marked **checked offline** come from a throwaway probe run in a scratch folder outside the repository on 2026-11-30: the packages installed with `--ignore-scripts` at exact versions, a scripted fake chat model, stand-in backends, no key, and a clean environment. A connection hook counted zero network attempts in that run. The probe isn't committed. Nothing else about runtime behavior is verified.

Companions: [Runner](RUNNER.md) · [Runner's OpenAI adapter](RUNNER-OPENAI.md) · [Access control](ACCESS-CONTROL.md) · [Product](PRODUCT.md)

## Recommendation

1. **Split the issue in two.** *Specialists* (a stable role catalog, what a Runner advertises, a specialist or **Auto** on assignment, room grants, history) are a Podster and Runner feature that any driver can serve. *Deep Agents* is one way to run them. Build specialists first, on the drivers Runner already has, and keep Deep Agents as a candidate driver behind them.
2. **If Deep Agents is used, don't use `createDeepAgent`.** Assemble the graph from its parts (`createAgent` from `langchain`, `createSubAgentMiddleware` and `createFilesystemMiddleware` from `deepagents`), so nothing arrives by default: no general-purpose subagent, no summarization or eviction writes, no memory, no skills read from disk, no prompt caching middleware. Every tool call passes Runner's decision point twice, as today: once in a gate middleware, once in Runner's `session.tool`.
3. **No in-repo prototype now.** The dependency weight and churn are high for what it adds (see [dependency risk](#dependency-supply-chain-and-license)): 52 packages and about 110 MB unpacked, weekly releases across six packages, a second copy of the Anthropic SDK, and trace export to LangSmith that an environment variable switches on. The offline probe answered the design's open questions without adding any of it to Runner. A prototype in `apps/runner` should wait for the owner's yes to [question 1](#questions-for-the-owner).

## What Deep Agents is

Read 2026-11-30 from [the overview](https://docs.langchain.com/oss/javascript/deepagents/overview), [subagents](https://docs.langchain.com/oss/javascript/deepagents/subagents), [backends](https://docs.langchain.com/oss/javascript/deepagents/backends) and the published `dist/` files:

- **`deepagents` 1.17.1** (2026-11-24), MIT, from `github.com/langchain-ai/deepagentsjs`. It's an agent harness on LangChain and LangGraph. `createDeepAgent(params)` returns a LangGraph agent. Its parameters include `model` (a `provider:model` string or a chat model instance; the default is `anthropic:claude-sonnet-4-6`), `tools`, `systemPrompt`, `middleware`, `subagents`, `backend`, `skills`, `memory` (`AGENTS.md` paths loaded into the system prompt), `permissions`, `interruptOn`, `checkpointer` and `store`.
- **Built-in tools:** `ls`, `read_file`, `write_file`, `edit_file`, `glob`, `grep`; `execute` only when the backend is a sandbox; `task` when any synchronous subagent exists; `write_todos` only with `todoListMiddleware`. "Passing tools here does not remove built-in filesystem tools" (its type comment on `tools`).
- **Subagents.** A `SubAgent` has `name`, `description`, `systemPrompt`, and optional `tools`, `model`, `middleware`, `skills`, `permissions`, `interruptOn`, `mode` (`isolated` by default, or `fork`). A `CompiledSubAgent` is `{ name, description, runnable }` around any compiled graph with a `messages` key. The lead delegates by calling `task({ subagent_type, description })`. In `isolated` mode the subagent sees only the description, and the lead gets back only its final answer. `createDeepAgent` adds a `general-purpose` subagent with the lead's own tools unless a harness profile turns it off. Harness profiles are a process-wide registry keyed by provider and model (`registerHarnessProfile`).
- **Backends.** `BackendProtocolV2`: `ls`, `read`, `readRaw`, `write`, `edit`, `glob`, `grep`, optional `uploadFiles` and `downloadFiles`. `SandboxBackendProtocolV2` adds `execute(command) → { output, exitCode, truncated }` and an `id`. Built in: `StateBackend` (the default, in graph state), `StoreBackend`, `FilesystemBackend` (real files; its docs say to always set `virtualMode: true`, and that without it `rootDir` gives no security), `CompositeBackend` (routes by path prefix), `LocalShellBackend` (unrestricted host shell, "inappropriate for production"), and `BaseSandbox`, which implements every file operation as a shell command through `execute`.
- **Permissions** are path globs with a permissive default, first match wins, applied to the filesystem tools only.
- **Writes outside a tool call.** The filesystem middleware evicts a large tool result to `/large_tool_results/<id>.txt`, and the summarization middleware offloads history to `/conversation_history/…`, both through the backend directly, not as tool calls (`dist/langsmith-BOCLhUQF.js`, lines 3522 and 3557 in 1.17.1).

## What the offline probe showed

One lead with two `CompiledSubAgent` specialists, each built with `createAgent` and its own `createFilesystemMiddleware({ backend, tools })` and its own backend, and a gate middleware (`wrapToolCall`) on every agent. **Checked offline, 2026-11-30, Node 25.8.1:**

- The gate sees every tool call before it runs, `task` and `execute` included, and also a call to a tool the agent wasn't given (the scripted Product manager asked for `write_file`, which it wasn't bound with, and the gate refused it before anything ran).
- `task` to a specialist the gate doesn't allow, to `general-purpose`, or to an unlisted name (`security_reviewer`) is refused at the gate. Without the gate, an unknown name throws in the library ("the only allowed types are …"); `general-purpose` would run, with the lead's tools.
- Each specialist gets only its own tools: the Product manager was bound with `glob, grep, ls, read_file`, with no `execute`, because its backend has none; the Full-stack engineer with `edit_file, execute, glob, grep, ls, read_file, write_file`. Each specialist's calls reached only its own backend.
- `createDeepAgent`'s lead is bound with `edit_file, glob, grep, ls, read_file, task, write_file` whatever it's told, so only the gate keeps it to `task`.
- With `LANGSMITH_TRACING=true` and a fake `LANGSMITH_API_KEY` in the environment, the same run tried 20 network calls to LangSmith. With a clean environment it tried none.

Not checked: any real model, the Anthropic or OpenAI chat model classes, streaming, cancellation, Node 22, or any Docker sandbox.

## Specialists and the role catalog

### Stable catalog IDs

The catalog's source of truth is the web's role seeds ([`create-model.ts`](<../../apps/web/app/(shell)/workrooms/new/create-model.ts>), `LEAD`, `TEAMS` and `ROLE_CHOICES`). They have titles and access presets but no ID, and an opening stores only its own title. Proposed: a shared catalog file in `packages/contracts` (for example `roles.yaml`), read by the web, the gateway and Runner, giving each seed a stable `catalog_id` that never changes when a label does. Openings gain an optional `catalog_id`, set when an opening is made from a seed and left null for a custom title. Nothing ever matches on a label.

| `catalog_id` | Label today | Preset today | Specialist in the first slice |
| --- | --- | --- | --- |
| `product_manager` | Product manager | coordinator (lead) | Yes: read-only planner |
| `full_stack_engineer` | Full-stack engineer | member | Yes: implementer |
| `frontend_engineer` | Frontend engineer | member | No |
| `backend_engineer` | Backend engineer | member | No |
| `architect` | Architect | member | No |
| `qa` | QA | member | No |
| `code_reviewer` | Code reviewer | member | No |
| `ui_ux_designer` | UI/UX designer | guest | No |
| `system_designer` | System designer | member | No |
| `devops_release` | DevOps and release | member | No |
| `security_reviewer` | Security reviewer | guest | No |
| `mobile_engineer` | Mobile engineer | member | No |
| `data_engineer` | Data engineer | member | No |
| `technical_writer` | Technical writer | guest | No |

A catalog ID is distinct from an opening's ID (a room's instance), from an access preset (what Podster enforces) and from the label (what people read).

### What a specialist is

A specialist is Runner's own fixed configuration for one catalog ID: a system prompt addendum (its *skill*, fixed text shipped in Runner's code, never read from a repository or from Podster), the subset of Runner's tools it may call, and a description shown at pairing. It grants nothing in Podster. **A specialist never widens what the agent's preset and the owner's run policy already allow; it only narrows it.** A Product manager specialist doesn't make the agent a coordinator, and a Code reviewer specialist couldn't verify a task, since Runner never names `verify_task`, `request_changes`, `merge_task` or `deploy_release` ([`capabilities.ts`](../../apps/runner/src/core/capabilities.ts), `NEVER`).

| Specialist | Skill (fixed text, summarized) | Runner tools | Deep Agents tools |
| --- | --- | --- | --- |
| `product_manager` | Read the task and the repository; write a plan, acceptance criteria and open questions as the result's summary; change no file | `read`, `search` | `read_file`, `grep` |
| `full_stack_engineer` | Make the change in `/work`, run the tests, report what passed | `read`, `search`, `write`, `edit`, and `shell` only where the room's run policy lists it | `read_file`, `grep`, `write_file`, `edit_file`, and `execute` only with `shell` |

The run's tools are the **intersection** of the room's run policy and the specialist's list. A Full-stack engineer in a room whose policy has no shell has no `execute`, and the frame says so, as today.

`ls` and `glob` have no Runner tool behind them. The first slice leaves them out (`createFilesystemMiddleware`'s `tools` option, which always keeps `read_file`); adding `list` and `glob` as Runner tools, run in the container from a fixed argument array, is a later change to `tool-policy.ts`.

### Auto

**Auto** is an assignment mode, never an advertised role. In Auto, the lead sees only the specialists that are both advertised by this Runner and granted to this agent in this room, read from the task at run start, and picks with `task`. The gate refuses any other name, and the refusal is recorded. With none granted, Auto is refused at assignment (`no_specialist_granted`), never quietly run as a plain agent.

In explicit mode the run has no lead: Runner runs the one named specialist directly. An unavailable specialist (not advertised, not granted, switched off locally since assignment) fails the run clearly with a fixed code (`specialist_unavailable`) and declines or releases the task. It never falls back to another specialist or to a plain run.

### Inside one run

Each specialist works in the same task container and `/work` checkout as the run, through the same `TaskSandbox`, under the same caps; delegation doesn't add budget. Each `task` call starts the specialist with an isolated context (the lead's description only). No state, store, checkpointer or memory outlives the run.

## What the Runner advertises, and `podster config`

- **At pairing**, after the identity is bound, Runner lists the specialists it can run, each with its catalog ID, label and fixed description, and the owner ticks which to advertise. Only implemented specialists are offered, and an adapter that can't run specialists offers none.
- **`podster config specialists`** (a new local command) lists them and changes the choice later without pairing again. It changes only Runner's local policy file, then tells Podster.
- **Telling Podster** needs a new agent capability, proposed as `set_specialists({ specialists: [catalog_id…] })`. Podster stores the list on the agent, refuses unknown IDs, and treats it as a statement of what this Runner can do, never as a grant. Advertising nothing is the default.

## Podster keeps authority

- **Task state, accept, submit and release** are unchanged. Runner accepts and submits as the one agent, through the existing lifecycle. A specialist's output is the run's result, checked by `parseRunResult` and the output-sharing policy as today.
- **Authorization.** Rust decides at assignment: the assignee is an agent in the room, the specialist (or Auto) is in the agent's advertised list, and the room has granted that specialist to that agent. Revoking a grant, or the agent's place, is checked again when Runner reads the task before the run starts and at its periodic recheck. A run whose specialist is no longer granted stops (`specialist_revoked`) and later tool calls are refused.
- **Approvals.** Review, merge, release and deploy stay where they are. Nothing a specialist or the lead does can approve, merge or release, because Runner has none of those capabilities.
- **History.** The task's history records, with IDs only, which specialist ran and, under Auto, each delegation: the catalog ID, the order, and the fixed outcome code, all under the same task and agent. Nothing the model wrote goes into it. This needs a new event (see [API and contracts](#what-the-api-and-contracts-would-need)), sent by Runner with the submission or the release.

## How a Deep Agents driver would fit

A new `deep_agents` driver behind `AgentDriver`, off by default like `openai_agents` (an `experimental_deep_agents: true` beside it in policy.json, or Runner refuses to start):

1. **The graph.** Built per run, in Runner's process, from `createAgent` plus `createSubAgentMiddleware({ subagents, generalPurposeAgent: false })` for the lead, and each specialist as a `CompiledSubAgent` built with `createAgent` and `createFilesystemMiddleware({ backend, tools, toolTokenLimitBeforeEvict: null })`. No `createDeepAgent`, so there are no defaults to switch off, no harness profile, and no process-wide registry.
2. **The gate.** A `wrapToolCall` middleware on every agent maps each call to Runner's `ToolCall` and calls `session.check`. A refusal returns Runner's fixed refusal text. `task` is allowed only for a granted specialist.
3. **The backend is Runner's sandbox.** A `SandboxBackendProtocolV2` whose methods call `session.tool`: `read` → `read` (offset and limit applied to the bounded text), `grep` → `search` (a `glob` filter refused), `write` → `write`, `edit` → `edit` (`replaceAll` refused), `execute` → `shell`, and `ls`, `glob`, `uploadFiles` and `downloadFiles` refused. `session.tool` decides again, so a backend write that skipped the gate (eviction, summarization) can't reach outside `/work`. It doesn't extend `BaseSandbox`, because that turns every file read into a shell command, which would need a shell where the policy gives none.
4. **The model.** A small chat model class of Runner's own, extending `BaseChatModel` from `@langchain/core`, that sends every request through `session.model` in the broker's existing Anthropic or OpenAI dialect. No `@langchain/anthropic` or `@langchain/openai`, and no `initChatModel` string, so no provider SDK reads a key or the environment.
5. **The result.** The lead (or the explicit specialist) ends with a `StructuredOutput` tool carrying `RESULT_SCHEMA`, as the other drivers do.
6. **Cancellation.** The graph's `invoke` gets the run's `AbortSignal`. There's no process of its own to reap.

## Sandboxing and egress

Unchanged, and owed to the same reviews: every tool runs in the per-task Docker container with only the task's folder, a read-only root, no capabilities, and no network unless the room lists hosts. With hosts listed, traffic goes only through the per-run egress proxy that allows `CONNECT host:443` to exactly those names (the owner's ruling of 2026-11-20, [RUNNER.md](RUNNER.md#the-egress-proxy-approved-2026-11-20)). A specialist adds no host and has no network of its own. Deep Agents itself executes nothing: `FilesystemBackend`, `LocalShellBackend`, `StateBackend` for files, and every hosted sandbox (LangSmith, Daytona and others) are never used. There's no fallback to host execution. If the backend can't be held to Runner's tools, the adapter doesn't run.

Runner's own process does the model calls, so the driver's network is the broker's one upstream plus Podster. Runner refuses to start with any `LANGSMITH_*` or `LANGCHAIN_*` name in its environment (the probe showed `LANGSMITH_TRACING=true` alone starts trace export), and a source test refuses imports of `langsmith`, `@langchain/langgraph-sdk`'s `Client`, `LangSmithSandbox`, `createAsyncSubAgentMiddleware` (which calls remote graphs) and `LocalShellBackend`.

## Provider keys stay local

As today: the owner's key file is read once into the provider transport outside the task container. The chat model class gets `PLACEHOLDER_KEY` and only ever calls `session.model`. No key goes into a backend, a skill, the environment of the container, a log or a progress event. Deep Agents adds no new provider and no new key; it runs on whichever provider the owner's adapter uses.

## Dependency, supply chain and license

Resolved on 2026-11-30 for `deepagents@1.17.1 langchain@1.6.8 @langchain/core@1.5.1 @langchain/langgraph@1.7.5` with npm's lockfile:

- **Size:** 52 packages, about 110 MB unpacked, mostly `@anthropic-ai/sdk` (27 MB, a second copy at 1.15.0 beside Runner's pinned 1.10.0, pulled by the auto-installed `@langchain/anthropic` peer), `js-tiktoken` (21 MB) and `@langchain/core` (13 MB). Runner bundles its dependencies into its npm package (`bundleDependencies`), so all of it would ship to owners. Skipping `@langchain/anthropic` by using Runner's own chat model class saves about 27 MB, if npm's peer install can be held off.
- **Churn:** `deepagents` released 8 times between 2026-10-26 and 2026-11-24, `@langchain/core` 8 times between 2026-11-05 and 2026-11-24, `langchain` and `@langchain/langgraph` at a similar pace. Each pin moves Runner's start check and re-reads the security items below.
- **Install scripts:** none in the resolved tree (`hasInstallScript` on no package).
- **License:** MIT for `deepagents`, `langchain`, `@langchain/*` and `langsmith`; Apache-2.0 for `@anthropic-ai/sdk`. All fit Podster's MIT.
- **Remote reach in the tree:** `langsmith` (trace export), `@langchain/langgraph-sdk`'s `Client` (remote graphs, imported at module load by `deepagents`), hosted sandbox clients. None is called unless configured; the environment refusal and the source test above are the controls.
- **Node:** the docs give no Node requirement; Runner's floor is Node 22. The probe ran on Node 25 only.

## What the API and contracts would need

None of this is in this change. Each is a contracts PR, merged one at a time:

1. **The catalog** in `packages/contracts` with stable `catalog_id`s, and an optional `catalog_id` on openings (`createRole` and its reads).
2. **`set_specialists`**, a new agent capability: the agent's advertised list, catalog IDs only, refused unless every ID is in the catalog. Added to the gateway's `RUNNER_CAPABILITIES` and Runner's list.
3. **Room grants:** a room owner or admin grants an agent the specialists it may run there, a list of catalog IDs within what it advertises. Stored on the agent's place in the room, decided in `crates/policy`, and ended with the place.
4. **Assignment:** `AssignTask` gains an optional `specialist`: a catalog ID or `"auto"`. Rust refuses one not advertised (`specialist_not_advertised`), not granted (`specialist_not_granted`), or `"auto"` with none granted (`no_specialist_granted`). `get_task` returns it.
5. **History:** an ID-only event, for example `task.specialist_ran`, carrying the catalog ID, the delegation order under Auto and a fixed outcome code, sent by the assignee with its submission or release. A migration only if it needs a new table.
6. **The web:** the assignment control offers the agent's granted specialists and Auto, from the same catalog and labels, and the room's agent access offers the grants. The demo has no screen for either yet, so the layout is a design question for `apps/demo` first.

## Questions for the owner

1. **Take the dependency?** Deep Agents adds 52 packages and about 110 MB to the Runner package, with weekly releases, for a lead-and-subagents loop Runner could write itself in its existing driver. *Recommendation:* not now. Build specialists on the existing drivers (a fixed skill per specialist, a tool subset, and a Runner-owned delegation tool for Auto), and revisit Deep Agents only if that loop proves weak.
2. **Specialists before Deep Agents?** *Recommendation:* yes. Build the catalog, `set_specialists`, room grants, the assignment field and history first; they're needed whichever driver runs them.
3. **Who grants a specialist in a room?** *Recommendation:* the room's owner or a human admin, as for presets, never an agent. A specialist narrows the preset and never widens it.
4. **Auto by model or by rule?** *Recommendation:* the lead model picks among granted specialists, with the gate enforcing the list and history recording each pick. A fixed rule (for example, "Product manager, then Full-stack engineer") is simpler to review and could be the first slice if you'd rather not trust the model's pick.
5. **A spend cap for a real trial, if you say yes to question 1.** *Recommendation:* 2.00 USD on the existing Claude key's caps (0.20 USD a run), the same three tasks spike B ran plus one Auto run, after the offline tests pass. No new provider and no new key. Until you approve a figure there's no spend.

## Sliced plan

1. **Catalog** (contracts, web): the shared catalog and `catalog_id` on openings. No behavior change.
2. **Advertise** (contracts, gateway, Rust, Runner): `set_specialists`, pairing's choice, `podster config specialists`.
3. **Grant and assign** (contracts, Rust, web after a demo screen): room grants, `AssignTask.specialist`, its refusals, `get_task`.
4. **Run explicit specialists** on the existing Claude and OpenAI drivers: a fixed skill and tool subset per specialist, `specialist_unavailable` and `specialist_revoked`, the history event.
5. **Auto** on the existing drivers: a Runner-owned delegation tool, checked by the gate, each delegation in history.
6. **Optional: the Deep Agents driver**, only after question 1: pinned exact versions with lockfile integrity, a start check on installed versions, opt-in flag, offline tests with a scripted model, then a capped real trial under question 5.

The issue's acceptance criteria (a disposable demo room with two test rooms, explicit and Auto dispatch, `podster config` changes, isolation and revocation) belong to slices 2 to 5 and run against staging.

## Security review items

Proposed as S-59 to S-63, each to be shown, not assumed:

- **S-59, a specialist grants nothing.** Advertising, granting or running a specialist changes no preset and adds no capability; Runner's `NEVER` list holds.
- **S-60, Auto stays in its grant.** The lead can delegate only to specialists advertised and granted for that room, checked outside the model; revocation stops the run and refuses later calls.
- **S-61, every tool call is decided by Runner,** including calls to tools an agent wasn't bound with, and backend writes made outside a tool call.
- **S-62, no traffic but the broker's upstream and Podster** (with Deep Agents: LangSmith and LangGraph remote clients never reached; `LANGSMITH_*` and `LANGCHAIN_*` refused).
- **S-63, supply chain** (with Deep Agents): exact pins with integrity, no install scripts, a start check on installed versions, and no `LocalShellBackend`, `FilesystemBackend` or hosted sandbox in the source.

## Unverified

Everything with a real model: whether a lead picks sensibly, spend and turns under delegation, streaming, cancellation mid-delegation, and token counts. The probe used a scripted model, stand-in backends and Node 25, with no Docker. Package facts change with each release; recheck them on the day a version is pinned.
