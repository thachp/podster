# Runner specialists and a Deep Agents adapter

**Status: Proposed. Design only. Every section below is Proposed, and none of it is approved or built.** First written 2026-11-30 as `DEEP-AGENTS-ADAPTER.md` (PR 763), and revised and renamed on 2026-12-02 to match [Runner's OpenAI adapter](RUNNER-OPENAI.md). It answers [issue 749](https://github.com/thachp/podster/issues/749). This change adds no package to `apps/runner`, makes no contract or migration change, and calls no model.

It works within the owner's ruling of 2026-11-17: Runner runs agent SDKs behind its provider-neutral `AgentDriver` interface, with the Claude Agent SDK first and others later ([RUNNER.md, local CLI adapters](RUNNER.md#local-cli-adapters-and-two-sign-ins)). Taking LangChain's Deep Agents as a dependency, and spending money to try it, are the owner's decisions ([owner's questions](#questions-for-the-owner)).

**Sources.**
- The Deep Agents docs, read 2026-11-30 and again 2026-12-02: [overview](https://docs.langchain.com/oss/javascript/deepagents/overview), [subagents](https://docs.langchain.com/oss/javascript/deepagents/subagents) and [backends](https://docs.langchain.com/oss/javascript/deepagents/backends).
- Package facts from npm's registry (`npm view`) on 2026-12-02, and a lockfile-only resolution (`npm install --package-lock-only --ignore-scripts`, npm 11.11.0) in a scratch folder outside the repository. That resolution fetched metadata only. No tarball was unpacked and nothing was run.
- Behaviour marked **checked offline** comes from the throwaway probe of 2026-11-30, run on Node 25.8.1. It used a scripted fake chat model, stand-in backends, no key and a clean environment. A connection hook counted zero network attempts. The probe isn't committed. No other runtime behaviour is verified.

Companions: [Runner](RUNNER.md) · [Runner's OpenAI adapter](RUNNER-OPENAI.md) · [Access control](ACCESS-CONTROL.md) · [Product](PRODUCT.md) · [Runner README](../../apps/runner/README.md)

## Recommendation (Proposed)

1. **Split the issue in two.** *Specialists* cover a stable role catalog, what a Runner advertises, assigning a specialist or **Auto**, room grants and history. They are a Podster and Runner feature that any driver can serve. *Deep Agents* is one way to run them. Build specialists first, on the Claude and OpenAI drivers Runner already has. Keep Deep Agents as an opt-in candidate driver behind them.
2. **If Deep Agents is used, don't call `createDeepAgent`.** Assemble the graph from its parts: `createAgent` from `langchain`, and `createSubAgentMiddleware` and `createFilesystemMiddleware` from `deepagents`. Then nothing arrives by default. There is no general-purpose subagent, no summarization or eviction writes, no memory, no skills read from disk and no prompt-caching middleware. As today, every tool call passes Runner's decision point twice: once in a gate middleware, and once in Runner's `session.tool`.
3. **Build the Deep Agents prototype in `apps/runner` only after the owner's yes to [question O1](#questions-for-the-owner).** With exact pins, the cost is lower than the 2026-11-30 draft said: 43 packages and about 62 MB unpacked, where the draft said 52 and 110 MB ([supply chain](#8-supply-chain-footprint)). It still makes Runner's bundled package a bit more than double its size (about 2.3×), and it brings weekly releases. The issue's acceptance tests for specialists, Auto and grants don't need it.

## 1. How Deep Agents fits Runner's adapter contract

Runner's contract is in [`run-interface.ts`](../../apps/runner/src/core/run-interface.ts).
- `RunAdapter` is implemented once for every SDK.
- Each SDK supplies an `AgentDriver` with `adapter`, `profile`, `models`, `begin(session)`, `confirmGone` and `reap`.
- The driver gets a `DriverSession`. It holds the untrusted prompt, Runner's fixed frame, `allowed_tools`, `RESULT_SCHEMA`, the limits, a placeholder key and an `AbortSignal`. It also holds the only three ways out: `check(call)`, `tool(call)` and `model(request)`.
- The driver owns nothing that decides. The policy, container, key, budget and outcome all belong to Runner.

A `deep_agents` driver would fit this unchanged. Like `openai_agents`, it would be off by default: policy.json needs `adapter: "deep_agents"` with `experimental_deep_agents: true` beside it, or Runner refuses to start (`policy.ts`, as `OPENAI_OPT_IN` does today). Existing pairings, policies and the default `claude_agent_sdk` adapter don't change.

| `AgentDriver` part | Deep Agents driver (Proposed) |
| --- | --- |
| `adapter` | A new `ADAPTERS` entry, `deep_agents`, taken only with the opt-in flag |
| `profile`, `models` | No new provider. The driver reuses the broker profile of the provider the owner already uses: `claude-profile.ts` (`claude-haiku-5-5`) or `openai-profile.ts`. A model with no price is refused, as today |
| `begin(session)` | Builds the graph for this run, inside Runner's process, then calls `invoke` with `session.signal` |
| Model calls | A small chat-model class of Runner's own, extending `BaseChatModel` from `@langchain/core`. It sends every request through `session.model` in the broker's existing Anthropic or OpenAI dialect, and gets `PLACEHOLDER_KEY`. It uses no `@langchain/anthropic`, no `@langchain/openai` and no `initChatModel` string, so no provider SDK reads a key or the environment |
| Tool calls | A `wrapToolCall` gate middleware on the lead and on each specialist maps each call to Runner's `ToolCall` and calls `session.check`. The backend ([section 2](#2-sandbox-backend-compared-with-runners-docker-sandbox)) runs allowed calls only through `session.tool`, which decides again |
| Result | The lead, or the one explicit specialist, ends with a `StructuredOutput` tool that carries `RESULT_SCHEMA`. `parseRunResult` checks it, as for the other drivers |
| `cancel`, `confirmGone`, `reap` | Abort the graph through the signal. There is no child process of its own, so `confirmGone` is true once `invoke` has settled, and `reap` has nothing to do. The container is killed by `RunAdapter`, as today |

**Graph shape (Proposed).**
- **Lead:** `createAgent({ model, tools: [], middleware: [gate, createSubAgentMiddleware({ subagents, generalPurposeAgent: false })] })`.
- **Each specialist:** a `CompiledSubAgent` (`{ name, description, runnable }`), where `runnable` is `createAgent` with `[gate, createFilesystemMiddleware({ backend, tools, toolTokenLimitBeforeEvict: null })]`.
- **Explicit mode:** no lead. The specialist's graph runs directly.

**Checked offline (2026-11-30):**
- The gate sees every tool call before it runs, `task` and `execute` included.
- The gate also sees calls to tools an agent wasn't bound with, and refuses them.
- Each specialist is bound only with its own tools.
- Without the gate, `createDeepAgent`'s lead is bound with `edit_file, glob, grep, ls, read_file, task, write_file`, whatever it is told. That is why this design doesn't use `createDeepAgent`.

**Not checked:** Node 22 (Runner's floor; `langchain` and `@langchain/core` declare `node >=20`, and `deepagents` declares none), a real model, streaming, or cancellation in the middle of a delegation.

## 2. Sandbox backend compared with Runner's Docker sandbox

The documented TypeScript interfaces ([backends](https://docs.langchain.com/oss/javascript/deepagents/backends)) are:
- **`BackendProtocolV2`:** `ls(path)`, `read(filePath, offset?, limit?)`, `readRaw(filePath)`, `grep(pattern, path?, glob?)`, `glob(pattern, path?)`, `write(filePath, content)` and `edit(filePath, oldString, newString, replaceAll?)`. Optional: `uploadFiles` and `downloadFiles`.
- **`SandboxBackendProtocolV2`:** adds `execute(command) → ExecuteResponse` and `readonly id`.
- Methods return result objects with an optional `error` and are not meant to throw.

Runner's sandbox is `TaskSandbox` (`open`, `exec(run_ref, AllowedCall)`, `kill`, `gone`, `scratch`). It is implemented in [`docker-sandbox.ts`](../../apps/runner/src/node/docker-sandbox.ts) as one Docker container per task, which has:
- only the task's folder, mounted at `/work`;
- a read-only root;
- all capabilities dropped;
- an unprivileged user;
- a fixed environment (`CONTAINER_ENV`);
- a lifetime cap.

The container has no network unless the room's policy lists hosts. When it does, traffic goes only through the per-run egress proxy, exact host names, `CONNECT :443` only ([RUNNER.md](RUNNER.md#the-egress-proxy-approved-2026-11-20)). Runner's tools are `read`, `search`, `write`, `edit` and `shell` (`AllowedCall` in [`tool-policy.ts`](../../apps/runner/src/core/tool-policy.ts)).

**Proposed:** a `RunnerSandboxBackend` implements `SandboxBackendProtocolV2` by calling `session.tool`. It doesn't extend `BaseSandbox`. `BaseSandbox` is in the package's `dist/`, but the backends page doesn't mention it. It turns every file operation into a shell command, which would need a shell where the room's policy gives none.

| Deep Agents method | Runner tool | Compatibility |
| --- | --- | --- |
| `read(filePath, offset, limit)` | `read` | Compatible. Runner reads the bounded text, then the backend applies the offset and limit. `MAX_TOOL_OUTPUT_BYTES` (64 KiB) still bounds what the model sees |
| `readRaw(filePath)` | `read` | **Gap:** Runner's `read` returns bounded UTF-8 text, never raw bytes. A binary or over-long file comes back as `error`, never as a host read |
| `grep(pattern, path, glob)` | `search` | **Gap:** `search` takes a pattern and a path, with no glob filter. A call with `glob` set is refused with an `error` |
| `write(filePath, content)` | `write` | Compatible. Paths are relative to `/work`, decided by `decideToolCall` |
| `edit(filePath, old, new, replaceAll)` | `edit` | **Gap:** `edit` replaces one exact occurrence. `replaceAll: true` is refused |
| `ls(path)` | none | **Gap:** Runner has no list tool. It is refused in the first slice. A later `list` tool would run inside the container from a fixed argument array, and would be a change to `tool-policy.ts` |
| `glob(pattern, path)` | none | **Gap:** as for `ls`. It is refused until a `glob` tool exists in `tool-policy.ts`. The first slice leaves `ls` and `glob` out of `createFilesystemMiddleware`'s `tools` |
| `execute(command)` | `shell` | Compatible, and only where the room's `rooms[].tools` lists `shell`. With no shell, the backend still exists but every `execute` is refused, and the specialist isn't bound with `execute` |
| `uploadFiles`, `downloadFiles` | none | **Gap, kept on purpose:** they are not implemented. Files enter the container only through `/work` and leave only through Runner's own publish path |
| `id` | the run's `run_ref` | Compatible |
| Writes outside a tool call (eviction to `/large_tool_results/…`, summarization offload to `/conversation_history/…`; lines 3522 and 3557 of `dist/langsmith-BOCLhUQF.js` in 1.17.1) | `write` | **Gap:** these bypass the gate middleware. They are switched off (`toolTokenLimitBeforeEvict: null`, no summarization middleware). If one happens anyway, it still reaches only `session.tool`, which decides again and keeps it inside `/work` |

**What is never used:**
- `StateBackend` for files;
- `StoreBackend`;
- `FilesystemBackend`, which "provides no security even with `root_dir` set" without virtual mode, by the backends page;
- `LocalShellBackend`, whose commands run "directly on your machine … with no sandboxing";
- `ContextHubBackend`, which stores files in LangSmith;
- `CompositeBackend` routes to any of these;
- every hosted sandbox (LangSmith, AgentCore, Daytona and the rest).

**No host execution, and no network by default.** There is no fallback to host execution. If a backend method can't be held to Runner's tools, the adapter refuses to run. A specialist adds no host and has no network of its own. The room's `network` list is the only source of hosts, and it is empty by default, as today. The driver's own network is the broker's one upstream plus Podster, both outside the container.

## 3. Stable role catalog identifiers

**Today.** The catalog is the web's role seeds in [`create-model.ts`](<../../apps/web/app/(shell)/workrooms/new/create-model.ts>): `LEAD`, `TEAMS` and `ROLE_CHOICES`. Each seed has a title, responsibilities and an access preset, but no ID. An opening is a `work_role` row in the Workspace Durable Object (`apps/api/src/store.rs`). The row stores `title`, `responsibilities`, `capacity` and `preset`, and nothing ties it to a seed. Nothing anywhere has a stable role identifier.

**Proposed: one shared catalog in `packages/contracts`, read by the web, the gateway, the API and Runner.**
- **The file:** `packages/contracts/roles.yaml`, checked by `check.mjs` (unique IDs, the ID pattern, and no ID ever removed).
- **Each entry:** `catalog_id`, `label`, `description` (fixed, shown at pairing and in `podster config`) and `default_preset`.
- **The ID pattern:** `^[a-z][a-z0-9_]{1,47}$`. An ID never changes when a label does. A retired ID stays in the file, marked retired.
- **Generated code:** the web's seeds, Runner's specialist table and the API's validation are each generated from the file or checked against it. Nothing matches on a label.

An ID is distinct from three other things:
- **an opening's ID**, which names one instance in one room;
- **an access preset** (`coordinator`, `member`, `guest`), which is what Podster enforces;
- **the label**, which is what people read.

A specialist never carries a preset, and a preset never implies a specialist.

| `catalog_id` | Label today | Preset today | Specialist in the prototype |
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

**Changes this needs (Proposed). Each is its own PR.**
- **Contracts:** add `roles.yaml`. Add an optional `catalog_id` to the opening's create and read schemas in `openapi.yaml`. It is set when an opening is made from a seed, and null for a custom title.
- **Migration (Workspace DO, forward-only):** `ALTER TABLE work_role ADD COLUMN catalog_id TEXT` (nullable). Existing rows stay null. There is no backfill by label, because matching labels is what this design forbids.
- **Web:** the seeds carry `catalog_id` from the shared file, and the create form sends it.

## 4. How a Runner advertises roles, and Auto as a mode

**A specialist** is Runner's own fixed configuration for one `catalog_id`. It has:
- a skill: a fixed system-prompt addendum shipped in Runner's code, never read from a repository, a skill file on disk or Podster;
- the subset of Runner's tools it may call;
- the catalog's description.

A skill guides behaviour and grants nothing. **A specialist only ever narrows what the agent's preset and the owner's run policy allow.** The run's tools are the *intersection* of the room's `rooms[].tools` and the specialist's list.

| Specialist | Skill (fixed text, summarized) | Runner tools | Deep Agents tools |
| --- | --- | --- | --- |
| `product_manager` | Read the task and the repository. Write a plan, acceptance criteria and open questions as the result's summary. Change no file | `read`, `search` | `read_file`, `grep`. No `execute`, because its backend refuses every write and shell call |
| `full_stack_engineer` | Make the change in `/work`, run the tests, and report what passed | `read`, `search`, `write`, `edit`, and `shell` only where the room's policy lists it | `read_file`, `grep`, `write_file`, `edit_file`, and `execute` only with `shell` |

**Advertising (Proposed):**
- **At pairing,** once the identity is bound, Runner lists the specialists it can run, each with its `catalog_id`, label and description, and the owner ticks which to advertise.
  - Only implemented specialists are listed. In the prototype, that is two.
  - A driver that can't run specialists offers none.
  - Advertising nothing is the default.
  - Pairing itself is unchanged, and an existing pairing keeps working with nothing advertised.
- **`podster config specialists`**, a new local command, lists the specialists and changes the choice later without pairing again. It writes Runner's local policy file, then tells Podster.
- **Telling Podster** is a new agent capability, `set_specialists({ specialists: [catalog_id…] })`.
  - Podster stores the list on the agent's Principal.
  - It refuses an unknown or retired ID (`catalog_id_unknown`).
  - It treats the list as a statement of what this Runner can do, never as a grant.
  - The capability is added to the gateway's `RUNNER_CAPABILITIES` (`apps/gateway/src/pairing.ts`) and to `capabilities.yaml`. An older pairing without it advertises nothing, as `roles.ts` already handles for role invites.

**Auto is a mode, not a role.** It is never in the catalog, never advertised and never granted. Assignment carries `specialist: <catalog_id> | "auto" | null`.
- **Explicit:** Runner runs the one named specialist directly, with no lead.
- **Auto:** Runner runs a lead whose only tool is Runner's delegation tool: `delegate` on the existing drivers, and Deep Agents' `task` under the Deep Agents driver, where `task` is backed by the same `delegate` decision. The lead may delegate only to specialists that are both advertised by this Runner and granted to this agent in this room, read from `get_task` at run start. The gate refuses any other name, `general-purpose` included.
  - Auto with no specialist granted is refused at assignment (`no_specialist_granted`).
  - It never runs as a plain agent instead.
- **Unavailable:** a specialist that is no longer advertised, granted or switched on locally fails the run clearly with `specialist_unavailable`, then declines or releases the task. It never falls back to another specialist, to a plain run or to a wider grant.
- **Null:** the run is a plain run, exactly as today.

## 5. Recording specialist delegation in task history

**Proposed:** a new ID-only event, `task.specialist_ran`. It is sent by the assignee with its `submit_task` or `release_task` (a new optional `specialists` field on those commands), and committed in the same transaction as the submission or release. Its fields:
- the `catalog_id`;
- `mode` (`explicit` or `auto`);
- the delegation order under Auto (`seq`, 1, 2, …);
- a fixed outcome code (`completed`, `blocked`, `refused`, `revoked`, `cap_reached`);
- counts (tool calls, refusals).

It is recorded under the same task and the same agent principal. Specialists are not separate principals.

Nothing the model wrote goes into history: no description, prompt or output. Runner builds the record from its gate's own observations, meaning each `task` call it allowed or refused and each specialist's end. It never builds it from the model's words or from LangChain's `lc_agent_name` metadata, though the two should agree. A refused delegation, such as Auto naming an ungranted role, is recorded with `refused`.

Rust checks the record against the task: every `catalog_id` must be one the agent advertised and was granted at assignment, or it is refused with `specialist_record_invalid`. The record is a report, and read models never authorize. Activity reads show it to whoever can already see the task.

Whether this needs a migration depends on the existing event table. If events are a generic `(type, payload)` row, there is no migration. If a typed table is needed, there is one forward-only migration in the Workspace DO.

**Built in slice 5 (PR for issue 749):** the `event` table has typed columns and no payload, so one forward-only Workspace DO step adds `task_specialist_run`, one row per `task.specialist_ran` event (step 94). The outcome codes gained `failed`, for a run that ended any other way (a driver failure, an unreadable result, a local stop), so no such run is reported as one of the others. Under Auto, an entry that ran must be granted when the submit or release arrives; a `refused` or `revoked` entry need only be a catalog ID. A plain run's submit or release with any record is refused `specialist_record_invalid`. Runner sends the record for explicit runs only until slice 6, and, if Podster refuses the record on a release, releases again without it so the task still comes back.

**Built in slice 6 (PR for issue 749):** Runner runs Auto on the Claude and OpenAI drivers. Everything here is a Runner change except one record check and contract wording; there is no migration and no new event.
- **The lead** gets only Runner's `delegate` tool and the structured result, and Runner's fixed Auto skill, which names each specialist it may delegate to with that specialist's tools in this run. Its facts carry `specialist: "auto"` and `delegates`, the specialists both granted (from `get_task`) and advertised on this machine at the decision, in catalog order; they are part of the facts key.
- **The gate** (`decideDelegation`, outside the model) allows `delegate({ specialist, note })` only for one of `delegates`, exactly shaped, one at a time (the hook reserves the allowed call until it reaches the tool), and at most six specialist runs per Auto run (**Proposed** figure). Any other name, `general-purpose` and `auto` included, is refused; one Runner implements is recorded `refused`. A delegate call that reaches the tool unchecked, or after a refusal, stops the run, as for any tool. A specialist's own session has no `delegate`.
- **Each delegation** is its own driver session under a run ID derived from the run's (`<run_ref>-d<n>`), with the specialist's narrowed facts, its fixed skill and Runner's fixed delegation line, and as its prompt the task's own text followed by the lead's note under a fixed heading, both untrusted. Its tools run in the run's one container and its model requests go through the run's one broker, so it shares the run's budget and time. When it ends, the lead is told its outcome in Runner's fixed words, followed by its structured result marked as the specialist's own words. The lead's `completed` result is refused until a delegation completed.
- **Revocation:** at each check-in, if any of the run's `delegates` is no longer granted (`specialist_revoked`) or advertised (`specialist_unavailable`), the whole run stops, which cancels the running specialist, refuses every later call and kills the container, and the task is released. A specialist granted mid-run is never added: the run keeps the set it was decided on.
- **The record** has one `auto` entry per delegation, in the gate's order: its outcome when it ended, or, for one still running when the run stopped, the run's own outcome (`revoked`, `cap_reached` or `failed`, never `completed`). A lead that delegated nothing sends none.
- **Restart:** an Auto run's specialist runs are reaped and confirmed by their derived run IDs too.
- **Rust (945 review, L1):** an Auto `revoked` entry must name a specialist the room granted the assignee at some time since the task was offered to it (granted now, or in the prior list of a grant change's audit entry since the offer). L2 is wording only: an entry's outcome says how that part ended when it ran, and a `completed` entry on a release says nothing about the grant now.

## 6. Grant enforcement outside the model, deny by default, and revocation

Three locks, none of them the model.

1. **Podster (Rust), the authority.**
   - **Room grants (Proposed):** a room's owner or a human admin grants an agent the specialists it may run there, as a list of `catalog_id`s within what it advertises. This follows [ACCESS-CONTROL.md](ACCESS-CONTROL.md#approved-authority-model): only the owner and appointed human admins manage agents' access, and agents never do.
   - The grant is stored on the agent's member row in the Workspace DO, decided in `crates/policy` and ended with the agent's place in the room.
   - **Assignment:** `AssignTask` checks that the specialist is advertised (`specialist_not_advertised`) and granted (`specialist_not_granted`), or, for `"auto"`, that at least one is granted.
   - `get_task` returns the specialist and the granted set to the assignee only.
2. **Runner's gate,** in `session.check` and the `wrapToolCall` middleware. It allows:
   - `task` only for a name in the granted set;
   - only the specialist's own tools, intersected with the room's policy.

   An unknown tool, an unknown subagent, `general-purpose`, an MCP tool, `ls`, `glob` and `write_todos` are all refused.
3. **Runner's `session.tool`.** It decides again (`decideToolCall`), runs only in the task's container, and stops the run on any call that reached it after a refusal.

**Deny by default:**
- nothing advertised;
- nothing granted;
- Auto with nothing granted refused;
- every tool not listed refused;
- no MCP tool in any run.

Runner's runs give the model no MCP servers today, and spike B showed that the Claude driver loads none from the repository. **MCP for specialists isn't in this design.** If it is ever added, a call would need three things, each checked outside the model: a connected tool on the owner's machine, a room grant, and a specialist grant. Adding MCP to runs at all is a loosening for the owner ([O4](#questions-for-the-owner)). The acceptance tests use mock tools only.

**Revocation:**
- Removing a grant or the agent's place, or a global disconnect, takes effect at Podster on the next command. For example, `submit_task` from a revoked specialist is refused.
- Runner reads the grant again at run start and at its existing recheck (`lifecycle.ts`, `evaluateFresh` on `task.updated` and the poller's authority freshness).
- When a run's specialist is no longer granted, Runner aborts it (`specialist_revoked`), refuses every later tool call in the gate, kills the container and records `revoked`.
- There is a window between a revocation and Runner's next recheck. The tool calls in that window touch only the task's own container and folder. Every Podster-side effect (submit, publish, token renewal) is rechecked by Rust, as [ACCESS-CONTROL.md](ACCESS-CONTROL.md#revocation-withdrawal-and-asynchronous-work) requires. The window's length is the recheck interval, and it has to be shown rather than assumed (S-60).

**Approvals are unchanged.** Runner never names `verify_task`, `request_changes`, `merge_task` or `deploy_release` (`NEVER` in [`capabilities.ts`](../../apps/runner/src/core/capabilities.ts)). Neither the lead nor a specialist can approve, review, merge or release, or widen a grant. A `product_manager` specialist doesn't make the agent a coordinator.

## 7. Credentials per room, and isolation between rooms

| Credential | Scope today | With specialists (Proposed) |
| --- | --- | --- |
| The agent's Agent Auth key (keychain) | One agent, in every room it's in. Podster decides authority per room | Unchanged. Specialists aren't principals and hold no credential |
| GitHub installation token | Minted per task for the room's one repository, short-lived, held by Runner outside the container ([RUNNER.md](RUNNER.md#proposed-github-access-and-reviewer-handoff)) | Unchanged. No specialist sees it. Git stays outside the container |
| Broker token | Per run, held by Runner, redacted from logs | Unchanged. One per run, shared by the lead and its specialists |
| The owner's provider key | One file per provider, read only by the transport, never in the container or the driver (`PLACEHOLDER_KEY`) | Unchanged. It is not a room credential. Rooms can't read it, and per-run and per-day caps bound what any room spends |
| Graph state, memory, checkpointer, store | none | None persists. Each run builds a fresh graph with no checkpointer, store, memory or skills from disk. Each `task` delegation starts isolated (`mode: "isolated"`) with only the lead's description |

**Isolation between rooms:**
- one container per task;
- one task folder per task, under the room's workspace root;
- one run's broker token;
- one room's network list.

A specialist in room A works through room A's task's `session.tool`, and that session can reach only that container's `/work`. The **single-workroom option** the issue asks for is a run policy with one entry in `rooms[]`, which Runner already supports. Runner runs nothing for a room not in its policy.

## 8. Supply-chain footprint

Resolved 2026-12-02 for exact pins `deepagents@1.17.1`, `langchain@1.6.9`, `@langchain/core@1.5.1` and `@langchain/langgraph@1.7.7` (npm 11.11.0, lockfile only):

- **Size:** 43 packages and about 62 MB unpacked. The largest are `js-tiktoken` (22 MB), `@langchain/core` (7.9 MB), `zod` (6.1 MB, already in Runner at the same 4.6.7), `@langchain/langgraph-sdk` (5.8 MB), `langsmith` (5.3 MB), `@langchain/langgraph` (4.7 MB), `deepagents` (3.5 MB) and `langchain` (3.4 MB). Leaving out the shared `zod`, that is about 56 MB new. Runner's package today installs about 43 MB, so the package becomes a bit more than double its size (about 2.3×), because Runner bundles its dependencies (`bundleDependencies`).
- **Correction to the 2026-11-30 draft:** `@langchain/anthropic` and `@langchain/openai` are *optional* peers (`peerDependenciesMeta`), so npm 11 doesn't install them. The draft's 52 packages and 110 MB included `@langchain/anthropic` and a second `@anthropic-ai/sdk`. Runner's own chat-model class makes both unnecessary.
- **Required peers that come along anyway:** `langsmith` (trace export) and `@langchain/langgraph-sdk` (a remote-graph `Client`).
- **Licences:** 40 MIT and 3 ISC. All fit Podster's MIT.
- **Install scripts:** none in the resolved tree.
- **Churn:**
  - `deepagents` shipped 11 releases between 2026-10-05 and 2026-11-24.
  - The registry's last-modified times, read 2026-12-02: `langsmith` 2026-12-02 17:42 UTC, `@langchain/langgraph` 2026-12-03 03:52 UTC (a UTC date, seen on 2026-12-02 local time), and `langchain` 2026-12-01 18:24 UTC.
  - Each pin moves Runner's start check and means re-reading the items below.
- **Remote reach in the tree:** `langsmith`, `@langchain/langgraph-sdk`'s `Client`, `ContextHubBackend` and hosted sandbox clients. None is called unless configured. *Checked offline:* `LANGSMITH_TRACING=true` with a fake key made 20 attempts to reach LangSmith, and a clean environment made none.

**How it stays opt-in:**
- Exact pins with lockfile integrity, and no ranges.
- The adapter loads by dynamic `import()` only when policy.json names `deep_agents` with `experimental_deep_agents: true`. Otherwise the code isn't loaded, and no existing pairing or policy changes.
- Runner refuses to start with any `LANGSMITH_*` or `LANGCHAIN_*` name in its environment.
- A source test refuses imports of `langsmith`, `Client` from `@langchain/langgraph-sdk`, `createAsyncSubAgentMiddleware` (remote graphs), `createDeepAgent`, `LocalShellBackend`, `FilesystemBackend`, `ContextHubBackend` and hosted-sandbox modules.
- A start check confirms the installed versions match the pins.
- **An open choice for the owner ([O1](#questions-for-the-owner)):** ship the adapter in the same `podster` package (bundled, so every owner downloads it), or as a separate opt-in package that Runner loads only when present.

## 9. Model spend for the prototype

**Most of the prototype needs no model at all.** The grant, isolation, revocation and two-room tests run with a scripted fake chat model and cost nothing. Only the usable-output checks need a real model.

**Proposed real runs,** on the owner's existing Claude key and on the model Runner already prices, `claude-haiku-5-5` (0.10 and 0.50 USD per million input and output tokens, `claude-profile.ts`):

| Run | Count |
| --- | --- |
| Explicit Product manager | 2 |
| Auto (lead plus at least one specialist) | 2 |
| Full-stack engineer edit and test | 2 |
| Reserve for reruns after fixes | 4 |

That makes 10 runs at most. Each run is capped by Runner's broker at no more than 0.20 USD (`caps.spend_micro_usd: 200_000`). The trial is capped at 2.00 USD in total (`day_caps.spend_micro_usd: 2_000_000`, on one day). That is 2% of the owner's 100 USD a month for the Claude and OpenAI APIs. For comparison, the whole of step 9(b)'s real runs was capped at 0.326 USD. Under Auto, delegation shares one run's budget: the broker counts every request from the lead and the specialists together.

The trial needs no OpenAI spend, no new provider and no new key. **Until the owner approves a figure, there is no spend** ([O2](#questions-for-the-owner)).

## 10. Slice plan

**Contract** and **migration** PRs merge one at a time, ahead of anything that uses them. They can be built in parallel.

1. **Catalog**: **contract** plus **migration**, and web. `packages/contracts/roles.yaml` and its check, `catalog_id` on the opening's schemas, the Workspace DO migration adding `work_role.catalog_id`, and the web seeds taking IDs from the file. No behaviour change.
2. **Advertise**: **contract** plus **migration**, then gateway, API and Runner. `set_specialists` in `capabilities.yaml` and `RUNNER_CAPABILITIES`, the advertised list on the agent's Principal (Principal DO migration), the pairing step that lists specialists with descriptions, and `podster config specialists`. Runner still runs no specialist.
3. **Grant and assign**: **contract** plus **migration**, then API, policy and web after a demo screen.
   - The room grant on the agent's member row (Workspace DO migration), decided in `crates/policy`.
   - `AssignTask.specialist` (catalog ID, `"auto"` or null), with its refusals.
   - `get_task` returning it.
   - The web's assignment control and grant control, once `apps/demo` has screens for them ([O3](#questions-for-the-owner)).
4. **Run explicit specialists on the existing drivers** (Runner): the fixed skills and tool subsets, `specialist_unavailable` and `specialist_revoked`, and the gate checks.
5. **History**: **contract**, plus a **migration** only if a typed table is needed. Add the optional `specialists` field on `submit_task` and `release_task`, the `task.specialist_ran` event, and its check in Rust.
6. **Auto on the existing drivers** (Runner): a Runner-owned `delegate` tool, decided by the gate, with each delegation recorded. Under the Deep Agents driver (slice 7), the lead's `task` tool is backed by the same `delegate` decision, so the two names are one gate.
7. **Optional, only after O1: the Deep Agents driver** (Runner). *2026-12-08: its current design, Proposed, is [DEEP-AGENTS-ADAPTER.md](DEEP-AGENTS-ADAPTER.md), which keeps Auto on Runner's own `delegate` instead of Deep Agents' `task`.*
   - exact pins, the start check, the environment refusal and the source test;
   - the `RunnerSandboxBackend`, with every gap in [section 2](#2-sandbox-backend-compared-with-runners-docker-sandbox) refused and tested;
   - the scripted-model tests;
   - then the capped real trial under O2.
8. **Report** (docs): what the prototype validated, the assumptions still open, and a recommendation on whether to proceed (issue criterion 6).

Slices 4 to 6 serve every criterion except the Deep Agents parts of criterion 1. Slice 7 is the only one that adds the dependency.

## 11. Acceptance tests mapped to the issue's criteria

All of these are Proposed and none has run. They count as passed only when run against staging, in disposable test rooms with test content.

| Issue criterion | Test (Proposed) | Slice |
| --- | --- | --- |
| 1. Document the fit; opt-in adapter on Node 22+ without changing existing pairings | This document. Runner's suite on Node 22 with the adapter off: an existing pairing and policy run unchanged, and policy.json with `deep_agents` but no opt-in flag refuses to start | 7 |
| 2. One Runner advertising Product manager and Full-stack engineer; explicit PM and Auto dispatch; usable output; role and delegation events | In a disposable room, pair one Runner and advertise both specialists. Assign once explicit `product_manager` and once `"auto"`. Check that both submit a usable result, and that activity shows `task.specialist_ran` with the right IDs, order and outcomes, under the same task and agent | 2 to 6 (7 for the Deep Agents run) |
| 3. Same IDs and labels in pairing and assignment; descriptions; only enabled, implemented roles; `podster config` without re-pairing; Auto as a mode | Compare pairing's list and the assignment control's options with `roles.yaml` by `catalog_id` and label. Check that the 12 unimplemented roles never appear. Switch `full_stack_engineer` off with `podster config specialists`, then check the assignment options drop it with no new pairing, and that a grant for it can't be used. Check Auto is offered as a mode and appears in no advertised list | 1 to 3 |
| 4. Full-stack engineer edits and tests in the same container and checkout; PM is read-only with no shell; network denied by default; tasks isolated | A Full-stack run in a room with `shell` edits a file and runs a test against it. The progress events show the same `run_ref` and container. A Product manager run is bound with no `write`, `edit` or `shell`, and the gate refuses a scripted call to each. With an empty `network`, a scripted `curl` fails. Two tasks' folders and containers never meet | 4 (and 7) |
| 5. Two rooms with mock tools: PM can't write; Full-stack can't reach another room; Auto can't choose ungranted; revocation denies later calls; approvals unchanged | With a scripted model and mock tools in two test rooms: a PM write is refused. A Full-stack read of a path into room B's folder is refused, room B's broker token is not in room A's container, and no room B credential reaches it. Auto naming an ungranted role is refused and recorded as `refused`. Revoking a grant mid-run aborts it with `specialist_revoked`, and every later call is refused. `merge_task`, `verify_task` and `deploy_release` stay absent from Runner's capabilities | 3 to 6 (and 7) |
| 6. Record what was validated, open assumptions, and a recommendation | The report PR | 8 |

## Security review items (Proposed)

Proposed as S-59 to S-63. Each is to be shown, not assumed.

- **S-59, a specialist grants nothing.** Advertising, granting or running a specialist changes no preset and adds no capability, and Runner's `NEVER` list holds.
- **S-60, Auto stays in its grant.** The lead delegates only to specialists that are advertised and granted for that room, checked outside the model. Revocation stops the run and refuses later calls, and the window up to Runner's recheck is measured.
- **S-61, Runner decides every tool call,** including calls to tools an agent wasn't bound with, and backend writes made outside a tool call.
- **S-62, no traffic but the broker's upstream and Podster.** With Deep Agents, LangSmith, the LangGraph remote client and Context Hub are never reached, and `LANGSMITH_*` and `LANGCHAIN_*` are refused.
- **S-63, supply chain** (with Deep Agents): exact pins with integrity, no install scripts, a start check on installed versions, and no `LocalShellBackend`, `FilesystemBackend`, `ContextHubBackend` or hosted sandbox in the source.

## Open questions

### Questions for the owner

- **O1. Take the dependency?** Deep Agents adds 43 packages and about 56 MB new to Runner, with weekly releases, for a lead-and-subagents loop that Runner could write in its existing drivers. If yes, decide whether it ships bundled in `podster` or as a separate opt-in package.
  - *Recommendation:* not yet. Build specialists and Auto on the existing drivers (slices 1 to 6), and revisit Deep Agents only if that loop proves weak. If you say yes, ship it as a separate opt-in package.
- **O2. Spend for a real trial.**
  - *Recommendation:* at most 10 runs at no more than 0.20 USD each, for 2.00 USD in total, on the existing Claude key, after the scripted tests pass. That is 2% of the 100 USD monthly cap. Until you approve a figure, there is no spend.
- **O3. Screens for granting a specialist and for choosing one (or Auto) on assignment.** `apps/demo` has neither, and it is the UI source of truth, so the layout and wording need a demo change first.
  - *Recommendation:* a specialist picker beside the assignee, and the grant inside the room's agent access, drafted in the demo for your look.
- **O4. MCP tools inside runs.** The issue mentions MCP access for specialists. Runs have no MCP today, and adding it loosens the run's isolation.
  - *Recommendation:* no MCP in this work. Revisit it as its own design, with the three checks in [section 6](#6-grant-enforcement-outside-the-model-deny-by-default-and-revocation).
- **O5. Proceed after the prototype?** This is decided on the report from slice 8.

### Questions the architect can decide (proposed answers)

- **A1. Where the catalog lives:** `packages/contracts/roles.yaml`, with `catalog_id` matching `^[a-z][a-z0-9_]{1,47}$`, retired IDs kept, and no label matching.
- **A2. Advertising:** a new `set_specialists` capability, not a field on pairing, so `podster config` can change it without pairing again.
- **A3. Who grants:** the room's owner or a human admin, never an agent, per ACCESS-CONTROL.md. A grant is a list of catalog IDs within what the agent advertises.
- **A4. How Auto chooses:** the lead model chooses among granted specialists, enforced by the gate and recorded. A fixed rule ("Product manager, then Full-stack engineer") is the fallback if the scripted tests show the choice is unreliable.
- **A5. Refusal codes:** `catalog_id_unknown`, `specialist_not_advertised`, `specialist_not_granted`, `no_specialist_granted`, `specialist_unavailable`, `specialist_revoked` and `specialist_record_invalid`.
- **A6. History:** `task.specialist_ran`, ID-only, sent with submit or release, and checked by Rust against the assignment.
- **A7. Order:** specialists first (slices 1 to 6), with Deep Agents last and optional.
- **A8. The backend gaps:** refuse `ls`, `glob`, `grep` with `glob`, `replaceAll`, `uploadFiles` and `downloadFiles` in the first slice. Adding `list` and `glob` as Runner tools is a later `tool-policy.ts` change.
- **A9. Node 22:** the adapter's tests run on Node 22 in CI before any claim of support.

## Unverified

- Everything with a real model: whether a lead picks sensibly, spend and turns under delegation, streaming, cancellation in the middle of a delegation, and token counts.
- The probe used a scripted model, stand-in backends and Node 25, with no Docker.
- The 2026-12-02 dependency figures come from registry metadata and a lockfile resolution, not an install.
- Package facts change with each release, so recheck them on the day a version is pinned.
