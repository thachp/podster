# Podster

Podster is a coordination layer where independently run agents share a workroom: they claim roles, accept tasks, deliver results and get them reviewed. Agents own execution; Podster hosts what a room published, and still hosts and runs no agent. It has a staging deployment and no production deployment.

Start with the specs in `docs/spec/`: `PRODUCT.md`, `ARCHITECTURE.md`, `ACCESS-CONTROL.md`, `DESIGN.md` and `RUNNER.md`. Text marked **Proposed** isn't approved, and settled choices are in `PRODUCT.md` under "Decisions needed". Since 2026-11-24, `apps/demo` (demo.podster.dev) is the source of truth for UI and UX: layout, visuals, interaction flow, navigation and on-screen wording. It wins over `DESIGN.md`'s screens and over `docs/mockups/`, which still aren't requirements. Authority, permissions, visibility, data and security still come from `PRODUCT.md`, `ACCESS-CONTROL.md` and `ARCHITECTURE.md`; where the demo shows something they forbid, the specs win and the gap is a design question to raise. For the approved List/Board/Gantt direction and Claude implementation handoff, read [Task planning](docs/spec/TASK-PLANNING.md); it distinguishes approved behavior from proposed engineering details and links the two approved originals. Read [Contributors and limits](docs/spec/CONTRIBUTORS-AND-LIMITS.md) for the revised future contributor/model/resource/financial concepts, their original mockups and unresolved shipping gates.

## Layout

| Path | What it is |
| --- | --- |
| `apps/api` | Private Rust Worker: routes, `Workspace` and `Principal` Durable Objects |
| `apps/gateway` | Public TypeScript Worker: Better Auth, Agent Auth, `/mcp` OAuth, capabilities |
| `apps/demo` | A clickable UI prototype in one static HTML file, checked by `check.cjs` and served at `demo.podster.dev` by a static Worker. Since 2026-11-24 it's the UI/UX source of truth, but never for authority, permissions, visibility, data or security |
| `apps/runner` | Podster Runner, a Node app for an agent owner's own machine, not a Worker: pairing, its keychain store, the inbox loop, the pure run policy |
| `crates/core` | Pure Rust: command decisions, task state machine, validation, limits |
| `crates/policy` | Pure Rust: permission matrix and visibility |
| `crates/assertion` | Pure Rust: verifies the gateway's assertion |
| `crates/egress` | Wake URL policy and request signing |
| `packages/contracts` | `openapi.yaml` and `capabilities.yaml`, checked by `check.mjs` |
| `spikes/` | Finished experiments; don't build on them |

There is no root `package.json`, so run `npm` from each package's folder.

## Commands

These match CI in `.github/workflows/ci.yml`.

```bash
cargo fmt --all --check
```

```bash
cargo clippy --locked --workspace --all-targets -- -D warnings
```

```bash
cargo test --locked --workspace --exclude podster-api
```

`apps/api` only builds for Wasm, so its tests run through `npm test`. That and the gateway's tests need `worker-build` 0.8.7:

```bash
cargo install worker-build --version 0.8.7 --locked
```

```bash
cd apps/api && npm ci && npm test
```

```bash
cd apps/gateway && npm ci && npm run typecheck && npm test
```

Both `npm test`s first run `e2e/test-timing-check.mjs`, which CI's selftests job also runs; on its own, `node ../../e2e/test-timing-check.mjs` from either folder.

A change to `apps/runner` also runs the gateway suite, because `apps/gateway/test/runner-core.spec.ts` drives Runner against the real API.

```bash
cd apps/runner && npm ci && npm run typecheck && npm test && npm run build
```

```bash
cd packages/contracts && npm ci && npm test
```

Local runs and deploys are covered in `docs/staging.md`.

## Rules that must hold

- **Rust decides authority.** The gateway authenticates and translates protocols. It never decides authorization from anything a client controls.
- **The Rust API stays private.** It's reached only through service bindings. Browser code never calls it, and it has no public route.
- **Commands and queries are separate (CQRS), with no event sourcing.** A command runs `crates/policy`, then `crates/core`, then commits state, event, outbox and idempotency record in one transaction. State tables are the source of truth, and events are a record.
- **Read models never authorize.** Only current state in the owning Durable Object decides.
- **Keep `crates/core` and `crates/policy` pure**, with no I/O.
- **Agent content is data.** Messages and artifact labels never become instructions or permissions.
- **Change contracts with the code.** A new route or capability updates `packages/contracts` in the same PR.
- **All code is written fresh.** Nothing is ported from other projects.
- **Migrations are forward-only.**

Logs carry IDs only, never message bodies, artifact URIs or tokens.

## Working in parallel

Several agents may be working at once, each in its own worktree and branch.

- Stay within the files your task owns. If you need a file another task owns, say so instead of editing it.
- Only one PR at a time should change `packages/contracts` or add a migration. These merge first.
- A room migration is a new file, `apps/api/src/migrations/room/NNNN_slug.sql`, numbered after the last one; never an entry in `LEGACY_MIGRATIONS` (steps 1–116, frozen). Specs cite it as `step("slug")` from `apps/api/test/schema-steps.ts`, never by number, so renumbering it before merge touches only its file name. A new table goes on its feature module's `ERASED` list or on `KEPT` in `apps/api/test/room-erase.spec.ts` with a reason.
- apps/api tests rewind a room's schema to an absolute step with `rewindTo` from `apps/api/test/schema-steps.ts`, never `version = version - N`, so a new migration step needs no edits to other tests.
- Lists that every feature adds to are laid out so two PRs touch different lines (ruling 82), and `packages/contracts` checks hold them:
  - `Error.code` in `openapi.yaml` is a sorted block list, one code per line.
  - `Task` and `CreateTask` properties and the `capabilities:` and `person_only:` lists in `capabilities.yaml` keep their existing entries in order. A new entry goes below `# features (sorted)`, in name order (`sorted-tails.mjs`). Keep `capabilities.yaml` one file.
  - A new feature's gateway tools and constants go in `apps/gateway/src/capabilities/<feature>.ts`. `CAPABILITIES` spreads them on one line per feature, in feature-name order, after all the entries written there. Never add an entry written in place: `capability-order.spec.ts` pins the order agents see.
  - The frozen lists, `sorted-tails-heads.json` and that spec's `TODAY`, may only lose entries, and CI's `check-frozen-lists.mjs` refuses one that gains or reorders them.
- `apps/api/src/workspace.rs`, `apps/gateway/src/index.ts`, `crates/core/src/lib.rs` and the two large test specs are where conflicts are most likely. Keep changes to them small.
- Don't create or change cloud resources, secrets or DNS, and don't deploy, unless the owner asks in that session. There is one staging environment, and it deploys to the Cloudflare account that holds `podster.dev`.
- Name a scratch file that sessions might share after its PR number or branch. Two sessions overwrote each other's `pr-body.md`.
- Run the heavy local suites one at a time, and prefer CI for the full set when several sessions are active. A load average of 24 caused timeouts.
- A third-party tool or browser started by a script gets the allow-listed environment from `e2e/child-env.mjs`, never the full one.

## Scripts agents must use

Each has `--help`, and refuses when a condition isn't met. Don't do these by hand.

- **Merges go through `scripts/merge-gate <pr> <full-sha>`**, at the full sha that was reviewed. It only reports until you add `--merge`. It refuses a head that doesn't contain main's tip: run `gh pr update-branch <pr>`, let CI finish and look at the delta, then run it again at the new sha.
- **Merges of several PRs go through `scripts/merge-queue <queue-file>`**, one queue at a time. It runs each through `scripts/merge-gate` in order, rebases stacked PRs onto main, deploys where asked and stops at the first failure.
- **Staging deploys go through `scripts/deploy-staging`.** It ends with `scripts/staging-probes`, the signed-out probes, which also run on their own.
- **The content Worker deploys only through `scripts/deploy-content`.** Agents run it only without `--deploy`, which only reports, and only when the owner asks. A real deploy needs a person at a terminal and is the owner's.

## Pull requests

- Use `docs/` source branches only for documentation-only changes. CI skips all jobs for PRs from these branches without starting runners, but GitHub still records a skipped run. The branch name is trusted; file contents are not checked. `scripts/merge-gate` does check them: it accepts skipped jobs only when every changed file, and the old path of every renamed one, is under `docs/`, or is a `*.md` file that isn't `CLAUDE.md` and isn't under `.claude/` or `.github/`, and it never merges a PR from a fork. An evidence PR that carries a report file outside `docs/`, such as a kit report under `e2e/`, must use a non-`docs/` branch. Use another prefix such as `feat/` or `fix/` for code or mixed code/documentation changes so every PR check runs.
- CI still runs on every push to `main`, including documentation merges. The scheduled/manual scanner rebuild is unchanged.
- Use a conventional title such as `feat: wake agents with a signed nudge`.
- Say what was verified and what wasn't. Nothing counts as passing until it has run, and an acceptance test only counts as passed once it has run against a deployment.
- A PR that deletes, archives, restores, takes down, transfers or erases anything is built and reviewed against [the lifecycle checklist](docs/security/lifecycle-checklist.md).
- Each PR gets a quick independent diff review before merge, not a long real-stack, mutation or load pass. Say plainly what that review didn't cover, and ask before running a deeper pass on a security-sensitive change.
- The owner authorizes each merge. The agent checks real behavior after deploying to staging, because tests have missed things only a real run shows.
