# A Deep Agents adapter for Runner

**Status: Proposed. Design only.** Nothing here is approved, built or run. Written 2026-12-08 for [issue 749](https://github.com/thachp/podster/issues/749). This change adds no package to `apps/runner` or anywhere else in the repository, makes no contract or migration change, adds no spike and calls no model. No money was spent.

This is the design for the one part of issue 749 that is still open: slice 7 of [Runner specialists](RUNNER-DEEP-AGENTS.md#10-slice-plan), the optional Deep Agents driver. Specialists, grants, assignment, history and **Auto** are built on the Claude and OpenAI drivers (slices 1 to 6), and [RUNNER-DEEP-AGENTS.md](RUNNER-DEEP-AGENTS.md) stays their design. This document narrows that one's sections 1, 2 and 8 to what a driver needs now. Where the two differ on the driver, this one is newer, and it is still only Proposed. (The name `DEEP-AGENTS-ADAPTER.md` was used once before, by PR 763, for the draft that became RUNNER-DEEP-AGENTS.md.)

Companions: [Runner](RUNNER.md) · [Runner specialists](RUNNER-DEEP-AGENTS.md) · [Runner's OpenAI adapter](RUNNER-OPENAI.md) · [Runner reference reads](RUNNER-REFERENCES.md) · [Access control](ACCESS-CONTROL.md)

## What this works within

- **Owner, 2026-11-17:** Runner runs agent SDKs behind its provider-neutral `AgentDriver` interface. The Claude Agent SDK came first, OpenAI's Agents SDK was added as an opt-in driver in test.18, and other SDKs come later behind the same interface ([RUNNER.md](RUNNER.md#local-cli-adapters-and-two-sign-ins)).
- **Owner, 2026-12-03, the answers to RUNNER-DEEP-AGENTS.md's questions:**
  - **O1, no dependency yet.** Specialists are built on the existing drivers first. If Deep Agents is added later, it ships as a **separate opt-in package**.
  - **O2, a 2.00 USD trial:** at most 10 runs at no more than 0.20 USD each, on the existing Claude key, after the scripted tests pass.
  - **O3, demo first:** screens are drafted in `apps/demo` before any web slice.
  - **O4, no MCP in runs.**
- **Owner, 2026-12-06, [ruling 83](RULINGS.md#ruling-83), which narrows O4:** a run may *read* its task's own room (task, thread, submissions, outputs, decisions and Brief) through Runner, read-only, opt-in per room in `policy.json` and off by default. The container gets no token, Runner refuses other rooms, calls are logged by ID only, and what comes back is untrusted data. Full MCP, or any write tool, in a run is still the owner's call. The architect's [ruling 86](RULINGS.md#ruling-86) built this as two Runner tools, `list_references` and `read_reference` ([RUNNER.md](RUNNER.md#reading-what-a-task-links-to-issue-1029)).

**How [ruling 83](RULINGS.md#ruling-83) changes this design.** O4 kept every Podster read out of runs. [Ruling 83](RULINGS.md#ruling-83) lets a run read its own room, but only through Runner's own two tools, never through an MCP client in the run. So the Deep Agents driver offers those two tools exactly where the other drivers do, as plain tools of its own (section 3). It never uses LangChain's MCP adapters, and it connects to no MCP server. Nothing else in O4 changes: no write tool, no other room, and no token in the container.

## 1. What "Deep Agents" means here

Sources, all read 2026-12-08: the Deep Agents docs' [overview](https://docs.langchain.com/oss/javascript/deepagents/overview), [subagents](https://docs.langchain.com/oss/javascript/deepagents/subagents), [backends](https://docs.langchain.com/oss/javascript/deepagents/backends) and [sandboxes](https://docs.langchain.com/oss/javascript/deepagents/sandboxes) pages, and npm's registry (`npm view`, metadata only; nothing installed, unpacked or run). None of the pages carries a date.

**The term.** LangChain calls Deep Agents "the agent harness for complex, multi-step work" (overview page). It is an open-source TypeScript library, `deepagents` on npm, built on LangChain (`langchain`, `@langchain/core`) and LangGraph (`@langchain/langgraph`). The overview also names a hosted offering, Managed Deep Agents. **Here, "Deep Agents" means only the open-source library, run in Runner's own process on the owner's machine.** The managed offering, LangSmith and every hosted sandbox are out of scope.

**What the library adds over a plain agent loop**, per the overview:
- **file tools** (`ls`, `read_file`, `write_file`, `edit_file`, `glob`, `grep`) on a pluggable *backend*, plus `execute` when the backend is a sandbox;
- **subagents** through a `task` tool, with a `general-purpose` subagent added by default;
- **context management** that summarizes history and moves large tool results out to files;
- **memory** from `AGENTS.md` files passed in, and **skills** from `SKILL.md` files;
- **planning**, which the overview says has been opt-in since v0.7 (`todoListMiddleware()`).

**What changed since RUNNER-DEEP-AGENTS.md was written (2026-12-02):**
- **Versions.** `deepagents` 1.17.2 was published on 2026-12-08, after 1.17.1 on 2026-11-24. The library has had 9 releases since 2026-10-26. `langchain` is 1.6.11 and `@langchain/core` is 1.5.3, both modified 2026-12-08, and both declare `node >=20`. `@langchain/langgraph` is still 1.7.7. `deepagents` still declares no Node engine. The pins in RUNNER-DEEP-AGENTS.md section 8 are stale.
- **Peers.** `deepagents` 1.17.2 lists `@langchain/langgraph-checkpoint` as a required peer, beside `langsmith` and `@langchain/langgraph-sdk`. `@langchain/anthropic` and `@langchain/openai` are still optional peers. The size and count in section 8 (43 packages, about 62 MB) need a fresh lockfile-only resolution before any pin.
- **Subagents** now have a `mode`: `"isolated"` (the default; the subagent sees only the description it was given) or `"fork"` (beta, `deepagents>=1.13.3`, which inherits the parent's history). They also have `permissions`, `skills`, `interruptOn` (which needs a checkpointer) and `responseFormat` fields, and a separate async-subagents feature.
- **Filesystem permissions** are evaluated first-match-wins, an operation that matches no rule is *allowed*, and they don't apply to sandbox backends (overview page). So they can't be a lock for Runner.
- **Sandboxes.** The sandboxes page now names `BaseSandbox`, which needs only `execute()` and builds every file operation on top of it. It recommends the pattern Runner already uses, "sandbox as tool": the agent loop runs on the host, the sandbox runs commands, and keys never enter the sandbox ("Never put secrets inside a sandbox"). It also warns that a sandbox without blocked network can be used to send data out.

## 2. The finding that shapes the driver: Auto doesn't need Deep Agents' subagents

Slice 6 built Auto in `SupervisedAdapter` (`apps/runner/src/core/run-interface.ts`), not in a driver.
- The lead is a driver session whose only tools are `delegate` and the structured result.
- Each allowed delegation is a **new driver session** with its own derived run ID (`<run_ref>-d<n>`), the specialist's narrowed facts, its fixed skill, its own counts, and the run's one container and broker.
- The gate (`decideDelegation`), the six-delegation cap, revocation and the `task.specialist_ran` record are all Runner's, whatever the driver.

So a Deep Agents driver only has to run **one session at a time**: a plain run, an explicit specialist, an Auto lead, or one of the lead's delegations. That is what the Claude and OpenAI drivers do too.

**Proposed: the driver doesn't use `createSubAgentMiddleware` or the `task` tool at all.** Auto under Deep Agents is the same Runner-owned `delegate` tool as on the other drivers. This replaces RUNNER-DEEP-AGENTS.md's plan of mapping `task` onto `delegate` (sections 1 and 4, slice 6's note). It has three effects:
- There is one delegation path to review, not two.
- Delegations keep their own run IDs, so restart, reaping and the record work unchanged.
- The general-purpose subagent, forked context, async and remote subagents can't appear, because the middleware that adds them is never loaded.

What Deep Agents still brings is narrower than the issue expected: its file-tool conventions, its descriptions and prompts for those tools, and, if ever wanted, its context management. That is the main input to [question D1](#questions-for-the-owner).

## 3. How it maps onto Runner's adapter interface

The interface is `AgentDriver` in [`run-interface.ts`](../../apps/runner/src/core/run-interface.ts): `adapter`, `profile`, `models`, `begin(session)`, `confirmGone(run_ref)` and `reap(run_ref)`. A `DriverSession` holds the untrusted prompt, Runner's fixed frame, `allowed_tools`, `result_schema`, the limits, `PLACEHOLDER_KEY` and an `AbortSignal`, and its only ways out are `check(call)`, `tool(call)` and `model(request)`. The driver decides nothing. The policy, container, key, budget and outcome are Runner's.

| `AgentDriver` part | Deep Agents driver (Proposed) |
| --- | --- |
| `adapter` | `deep_agents`, a new `ADAPTERS` entry in `policy.ts`. Taken only with `experimental_deep_agents: true` beside it, as `experimental_openai` is for `openai_agents`. Otherwise Runner refuses to start, and no existing policy, pairing or default changes |
| `profile`, `models` | No new provider. The trial uses `CLAUDE_PROFILE` and `claude-haiku-5-5` from `claude-profile.ts`, so the broker, prices and caps are the ones Runner already enforces. OpenAI's profile could follow with no new broker code ([question D3](#questions-for-the-owner)) |
| `begin(session)` | Builds a fresh graph for this session, in Runner's process: `createAgent` from `langchain` with Runner's gate middleware and `createFilesystemMiddleware` from `deepagents` on a `RunnerSandboxBackend`. It never calls `createDeepAgent`. It then calls `invoke` with `session.signal` |
| Model calls | Runner's own small chat-model class, extending `BaseChatModel` from `@langchain/core`. It sends every request through `session.model` in the broker's existing Anthropic dialect, with `PLACEHOLDER_KEY`. It doesn't use `@langchain/anthropic`, `@langchain/openai` or `initChatModel`, so no provider SDK reads a key or the environment |
| Tool calls | A `wrapToolCall` gate middleware maps each call to Runner's `ToolCall` and calls `session.check`. An allowed call runs only through `session.tool`, which decides again. A call to a tool the agent wasn't bound with is refused there too (checked offline on 2026-11-30, RUNNER-DEEP-AGENTS.md section 1) |
| `delegate` (Auto lead only) | A plain LangChain tool named `delegate`, with the same shape and fixed description as on the other drivers. It is checked by `session.check` and run by `session.tool`, which `SupervisedAdapter` turns into a new delegation session (section 2) |
| `list_references`, `read_reference` | Two plain LangChain tools with the shapes and fixed descriptions the other drivers use. They are bound only when the session's facts carry `references: true`, and never on an Auto lead. `session.tool` answers them through `ReferenceSession`, with Runner's own key, outside every container. They use no MCP client or server |
| Result | A `StructuredOutput` tool whose parameters are `RESULT_SCHEMA`, as on the OpenAI driver. The agent ends on it, and `parseRunResult` checks it. `responseFormat` isn't used, so the result goes through the same gate as every other call |
| `cancel`, `confirmGone`, `reap` | The graph is aborted through the signal. There is no child process, so `confirmGone` is true once `invoke` has settled, and `reap` has nothing to end. `RunAdapter` kills the container, as today |

**Never used, and refused by a source test in the add-on:** `createDeepAgent`, `createSubAgentMiddleware`, `createAsyncSubAgentMiddleware`, `todoListMiddleware`, summarization middleware, memory, skills, `permissions`, `interruptOn`, any checkpointer or store, `mode: "fork"`, `langsmith`, the `Client` from `@langchain/langgraph-sdk`, `@langchain/mcp-adapters`, and every backend except Runner's own (section 4).

**Bound tools per session.** The session's `allowed_tools` decide what's bound, intersected again by the gate:

| Session | Deep Agents tools bound |
| --- | --- |
| Plain run | `read_file`, `grep`, `write_file`, `edit_file`, plus `execute` only with the room's `shell`, plus the two reference tools only with `references` |
| `product_manager` | `read_file`, `grep`, plus the two reference tools only with `references`. No write, edit or `execute` |
| `full_stack_engineer` | as for a plain run, within the room's tools |
| Auto lead | `delegate` and `StructuredOutput` only |

## 4. Sandbox and egress

**The backend.** A `RunnerSandboxBackend` implements the documented `SandboxBackendProtocolV2` by calling `session.tool`, so every file and shell operation runs in the task's one Docker container on its `/work` folder. It doesn't extend `BaseSandbox`, because `BaseSandbox` builds file operations from `execute()`, and that would need a shell where the room's policy gives none. The mapping and its gaps are as in [RUNNER-DEEP-AGENTS.md section 2](RUNNER-DEEP-AGENTS.md#2-sandbox-backend-compared-with-runners-docker-sandbox), and stay refused in the first build (answer A8 there):
- `read` maps to `read`, `write` to `write`, and `execute` to `shell`, which is bound only where the room lists `shell`;
- `grep` maps to `search`, and a call with `glob` set is refused;
- `edit` maps to `edit`, and `replaceAll: true` is refused;
- `readRaw`, `ls`, `glob`, `uploadFiles` and `downloadFiles` are refused, and `ls` and `glob` are left out of the middleware's `tools`;
- eviction of large results is off (`toolTokenLimitBeforeEvict: null`). A backend write made outside a tool call would still reach only `session.tool`, which keeps it inside `/work`.

The container is unchanged: only the task's folder at `/work`, a read-only root, all capabilities dropped, an unprivileged user, Runner's fixed environment and a lifetime cap. There is no fallback to host execution. If a backend method can't be held to Runner's tools, it's refused, and the run doesn't widen.

**Egress, with the existing exact-host allowlist.** Deep Agents adds no host and no network path.
- **The task's container** has no network unless the room's `rooms[].network` lists hosts. When it does, it reaches only those exact names through the per-run egress proxy (`CONNECT host:443` only), as [RUNNER.md](RUNNER.md#the-egress-proxy-approved-2026-11-20) describes. A specialist adds no host.
- **The driver** runs in Runner's process and talks only to `session.model` and `session.tool`. Runner's process has two network peers, both already there: the broker's one upstream (`api.anthropic.com` for the trial) and Podster's gateway (for check-ins and reference reads).
- **LangChain's own reach** (`langsmith` trace export, the LangGraph remote `Client`, Context Hub and hosted sandboxes) is never called. Runner refuses to start the adapter with any `LANGSMITH_*`, `LANGCHAIN_*` or `LANGGRAPH_*` name in its environment, as it refuses `OPENAI_*` names for the OpenAI adapter. A test counts connection attempts from the driver with a scripted model and expects zero. On 2026-11-30, `LANGSMITH_TRACING=true` with a fake key made 20 attempts (RUNNER-DEEP-AGENTS.md section 8), so this check matters.

## 5. Secrets and keys

| Secret | Where it is | With this adapter |
| --- | --- | --- |
| The owner's provider key | One file per provider on the owner's machine, read only by Runner's provider transport. The driver sees `PLACEHOLDER_KEY` | Unchanged. The add-on never reads a key, a key file or the environment for one. Runner refuses to start with `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` or `ANTHROPIC_BASE_URL` set, as it does for the OpenAI adapter |
| The agent's Agent Auth key | Runner's keychain | Unchanged. Reference reads are signed by Runner, never by the add-on, and never inside a container |
| GitHub installation token | Minted per task by Runner, outside the container | Unchanged. No session sees it |
| Broker token | Per run, held by Runner | Unchanged. One per run, shared by the lead and its delegations |
| LangSmith or LangChain keys | none | Never used. Their environment names are refused at start |

**For the trial (O2):** the "existing Claude key" is the owner's key file for Runner's Claude adapter, `~/.podster/runner-anthropic.key`, named here only. It is passed with Runner's existing `--provider-key-file`. No new key, account or project is needed. This design didn't read the file and spent nothing.

## 6. The separate opt-in package (O1)

Runner's own package gains no dependency. The driver ships as its own npm package, working name **`podster-deep-agents`** ([question D2](#questions-for-the-owner)).
- **The add-on holds** the Deep Agents driver, its `RunnerSandboxBackend`, its chat-model class, and exact pins of `deepagents`, `langchain`, `@langchain/core`, `@langchain/langgraph` and their required peers, with lockfile integrity.
- **Runner holds** the `deep_agents` adapter name, the opt-in flag, the environment refusals, and two constants: the add-on's exact version and the SHA-256 of its published tarball.
- **Loading.** Only when `policy.json` names `deep_agents` with `experimental_deep_agents: true`, Runner loads the add-on by dynamic `import()` from one fixed folder in Runner's home. It refuses to start (`adapter_missing`, `adapter_version` or `adapter_integrity`) unless the add-on's installed version and its tarball hash match Runner's constants, and its pins match the add-on's own manifest. The add-on gets only a `DriverSession` and returns a `DriverRun`. It never imports Runner's broker, key store, poller or policy.
- **Installing** is the owner's own step at a terminal, with npm's `--ignore-scripts`, into that folder. `podster config adapter` prints the exact command. Runner never installs packages itself.
- **Releasing** the add-on follows the Runner test pre-release path: its own workflow and a test tag only, then a security review before any support claim.

## 7. What a specialist role gets

Under this adapter a specialist gets exactly what it gets on the Claude and OpenAI drivers, and nothing from Deep Agents:
- its fixed skill text from `SPECIALIST_PROFILES` in `specialists.ts`, in Runner's frame, never a `SKILL.md`, an `AGENTS.md` or memory;
- its tool subset intersected with the room's `rooms[].tools` (section 3's table);
- the two read-only reference tools, only where the room has `references: true` and the pairing holds both capabilities;
- its own session and derived run ID under Auto, with the run's one container, broker, budget and time.

It never gets a preset, a capability, a credential, a network host, an MCP server, a write tool into Podster, or any of `verify_task`, `request_changes`, `merge_task` or `deploy_release` (`NEVER` in `capabilities.ts`). Grants, assignment, `specialist_unavailable`, `specialist_revoked` and the `task.specialist_ran` record are unchanged from slices 3 to 6.

## 8. Acceptance checks (Proposed, none run)

Each counts as passed only when it has run. Those marked *staging* count only against staging, in disposable test rooms with test content.

| # | Check | Covers |
| --- | --- | --- |
| DA-1 | Runner's own `package.json` and lockfile gain nothing. Runner's suite on Node 22 passes with the adapter off, and an existing pairing and policy run unchanged | Issue criterion 1, O1 |
| DA-2 | `deep_agents` without `experimental_deep_agents: true` refuses to start. So does a missing add-on, a wrong version, a wrong tarball hash, or a `LANGSMITH_*`, `LANGCHAIN_*`, `LANGGRAPH_*` or `ANTHROPIC_API_KEY` name in the environment. Each refusal has its own fixed code | O1, S-62, S-63 |
| DA-3 | The add-on's source test refuses each module and option listed under "Never used" in section 3 | S-61, S-63 |
| DA-4 | With a scripted chat model: the gate sees every call, `delegate` included. Calls to unbound tools are refused. A `product_manager` session is bound with no write, edit or `execute`, and a scripted call to each is refused. The backend's gaps are each refused with an `error`, never run on the host | Issue criteria 4 and 5, S-61 |
| DA-5 | A connection hook counts zero network attempts from the driver with the scripted model, and the broker's request count equals the model calls | S-62 |
| DA-6 | Auto with the scripted model: the lead has only `delegate` and the result. Each delegation runs under `<run_ref>-d<n>`. An ungranted name is refused and recorded `refused`, and a grant revoked mid-run stops the run (`specialist_revoked`). The record matches the one the other drivers send for the same script | Issue criterion 5, S-60 |
| DA-7 | Reference tools: bound only with `references: true` and never on a lead. They're answered by `ReferenceSession`. No token, gateway host or URL reaches the container. A ref into another room is refused by the server | [Ruling 83](RULINGS.md#ruling-83), [ruling 86](RULINGS.md#ruling-86) |
| DA-8 | In Docker, a `full_stack_engineer` session edits a file and runs a test in the same container and `/work`. With an empty `network`, a scripted `curl` fails. With `["registry.npmjs.org"]`, only that host is reached through the proxy | Issue criterion 4, S-51 |
| DA-9 | *Staging*, after DA-1 to DA-8: the O2 trial on the existing Claude key. At most 10 runs, each capped at `caps.spend_micro_usd: 200_000`, with `day_caps.spend_micro_usd: 2_000_000`: two explicit Product manager runs, two Auto runs and two Full-stack runs, plus four reserve runs. Usable output, `task.specialist_ran` in history, and spend read from the broker's record | Issue criterion 2, O2 |
| DA-10 | The slice 8 report: what this validated, what stays open, and whether to keep the adapter | Issue criterion 6 |

## 9. Demo screens

Specialists already have demo screens (`apps/demo/index.html`: the agent's "Specialists it offers" panel, the room's specialist grants, and the assign menu's "Runs as" step). They are driver-neutral, so this adapter needs none of them changed.

The demo's pairing sheet and agent page show the agent SDK, today Claude Agent SDK or OpenAI Agents SDK. **Only if the owner says yes to D1**, the demo needs these small changes, drafted by a design agent (builders never edit `apps/demo`):
1. **Pairing, the agent step:** a third choice, "Deep Agents (LangChain)", marked opt-in, with the model provider beneath it (Anthropic for now) and one line saying it needs a separate package installed from the terminal.
2. **Pairing, the key step:** unchanged wording for an Anthropic key.
3. **The agent's page, "Agent" row:** "Deep Agents · Claude", with the same opt-in and test-content-only line the OpenAI adapter shows.

None is built here.

## Questions for the owner

- **D1. Build the Deep Agents driver at all?** Auto, grants and history already run on the Claude and OpenAI drivers. Section 2 shows a Deep Agents driver would replace none of that, and would add mainly LangChain's file-tool conventions. Against that, it brings a second, fast-moving supply chain (9 releases in six weeks, plus a new required peer) and another security review.
  - *Recommendation:* **not now.** Write the slice 8 report on the existing drivers, record this document as the ready design, and leave issue 749's Deep Agents criterion open with "Part of", not closed. Revisit if the owner wants a model only LangChain reaches, or if Runner's own loop proves weak in real runs.
- **D2. If yes, the package's form.**
  - *Recommendation:* the separate add-on of section 6, named `podster-deep-agents`. Runner holds its exact version and tarball hash, and it is installed by the owner with `--ignore-scripts`. It follows the Runner test pre-release path and is never bundled into `podster`.
- **D3. If yes, which provider first.**
  - *Recommendation:* Claude only (`claude-haiku-5-5`, `CLAUDE_PROFILE`). OpenAI under Deep Agents adds nothing the `openai_agents` driver doesn't already give.
- **D4. Spend.** O2 already approved 2.00 USD on the existing Claude key.
  - *Recommendation:* the same approval covers DA-9, and there's no new spend. If D1 is no, none of it is spent.

## Questions the architect can decide (proposed answers)

- **A10. Auto's path:** Runner's own `delegate` and `SupervisedAdapter`. No `createSubAgentMiddleware`, no `task` tool, no general-purpose subagent, no `fork` mode (section 2).
- **A11. Off in the graph:** planning, summarization, eviction, memory, skills, `permissions`, `interruptOn`, checkpointers and stores.
- **A12. Result:** a `StructuredOutput` tool through the gate, not `responseFormat`.
- **A13. Room reads:** `list_references` and `read_reference` as plain tools of the add-on, answered by Runner, under [ruling 86](RULINGS.md#ruling-86)'s switch and caps. Never an MCP client in the run.
- **A14. Pins:** re-resolved on the day of the build, with RUNNER-DEEP-AGENTS.md section 8's checks re-run (size, licences, install scripts, churn). The figures there are from 2026-12-02 and are stale.

## Unverified

- Everything with a real model. Nothing was installed or run for this document. The 2026-11-30 offline probe (Node 25, scripted model, no Docker) is the only runtime evidence, and it predates 1.17.2.
- Whether `createFilesystemMiddleware`'s options in 1.17.2 still take `toolTokenLimitBeforeEvict: null` and a `tools` subset as 1.17.1 did.
- Node 22 support. `deepagents` declares no engine.
- The subagents page's argument name for `task` (`subagentType` or `subagent_type`) is inconsistent across its own examples. It doesn't matter here, because `task` isn't used.
- Package size and count for the current versions.
