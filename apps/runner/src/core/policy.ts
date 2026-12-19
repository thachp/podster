/**
 * Runner's run policy (M7 step 7; RUNNER.md "Run policy and budget"; decision 29 as the owner ruled it on 2026-11-17).
 * Pure: it imports nothing, reads no clock (`now` is an input), uses no randomness and does no I/O. A test holds it so.
 *
 * Inputs: the owner's local configuration (rooms, the organizations allowed in each, run mode, tools, network, caps),
 * the task's IDs, its `provenance` from `get_task`, the inputs the prompt will be built from, whether Runner's authority
 * is fresh (`Poller.authorityFresh()`, passed in as a value), the day's spend and reservations, and `now`. Output: ask,
 * run or refuse, with a reason code. Every input is copied to plain data once, at entry, and read as own properties
 * only, so a getter answers once and nothing on `Object.prototype` counts.
 *
 * - **Ask first is the default.** A room runs unattended only when the machine's owner set `mode: "unattended"` for that
 *   one room in this local configuration. There is no all-rooms setting, and nothing from Podster is read for the mode:
 *   the task is taken by its IDs alone, and a provenance with any field the contract doesn't have is refused (S-40).
 * - **The least-trusted author decides.** An unattended run needs the requester and every author of every input to be
 *   named, of the owner's organization, active, and not marked external by the server; and no input marked external.
 *   Unknown or inactive counts as external (F3, G1, G2). Either signal of externality wins: Runner's own comparison with
 *   the owner's organization, or the server's flag. Any of them makes it ask, never run.
 * - **Scope.** A requester or author whose organization is named and is neither the owner's nor listed for the room is
 *   out of scope, and the task is refused (RUNNER.md: "Do not start; report the missing scope"). An unknown organization
 *   can't be scoped, so it asks.
 * - **The room split.** Every unattended room needs the owner to have accepted the trust statement for it, the residual
 *   risk RUNNER.md asks every unattended setup to disclose (L3 on #455's review). A public room also needs the
 *   public-room warning (decision 232). The statement's text, version and hash live in `trust.ts`; the owner accepts it
 *   only through `podster trust` at a terminal, and the caller passes the rooms with a current acceptance as
 *   `trusted_rooms` (F-3 of the M7 security review). The policy file has no field for it: one naming `trust_statement`
 *   is refused whole, so a copied example can't switch it on.
 * - **Outputs** (S-34): a room's words and its push are shared without the owner's review only when the room says
 *   `outputs: "share"` and every author is internal. A public room also needs the owner's public-sharing acknowledgement
 *   for it (the owner's ruling of 2026-11-27), passed in as `shared_public_rooms` from Runner's own records, like
 *   `trusted_rooms`; without one its words are held, as every public room's were before.
 * - **Ideas** (issue 952, ruling 84): a room's optional `ideas: true` lets Runner file the idea a run's result proposes to
 *   the room's Ideas inbox, after the submission and only where that submission's words were shared. Off by default. It's
 *   a run fact only when on (`ideas: true`), so every other room's facts are exactly as before; the room's owner in
 *   Podster must also allow agent ideas, which Podster decides.
 * - **Work log** (issue 980, W5; the owner's Q2, accepted 2026-12-05): a completed run's result may carry a short work log,
 *   which Runner attaches to the submission after it went through, only where that submission's words were shared, by the
 *   room's output rule or the owner's yes on a review that showed the log. Podster holds it as a draft that only the
 *   person who controls the agent sees and shares. On by default; a room's `work_log: false` turns drafting off. It's a
 *   run fact only when off (`work_log: false`), so every other room's facts are exactly as before.
 * - **References** (issue 1029, ruling 86): a room's optional `references: true` gives a run two read-only tools that read
 *   what its task links to in its own room, through Runner's own credential. Off by default. It's a run fact only when on
 *   and the caller says this pairing holds both reference capabilities (`references_held`, from Runner's own stored
 *   grants), so every other room's facts, and a room's whose pairing is older, are exactly as before.
 * - **The prompt's inputs** must be exactly those `provenance` lists, in its order, and a change request exactly the one
 *   whose `event_id` provenance names (M2 on #455's review). Steps 8 and 9 build the prompt from those inputs only, and
 *   the change request from that event only.
 * - **Caps** on spend, run time, turns and output tokens, and the bounded `max_tokens` the broker writes into each
 *   request, are required, each a positive integer under a fixed ceiling, with no "none" (condition 3; spike B rulings 3
 *   and 5). A configuration lacking any of them is refused whole, as is anything else malformed.
 * - **Tools and network** are facts for step 9's adapter, which enforces them: no shell and no network unless listed by
 *   name (condition 2). The adapter's result tool is always named. A room's `network` lists exact lower-case host names
 *   (the owner's approval of 2026-11-20): the task's container then reaches those hosts, over HTTPS on port 443, through
 *   Runner's egress proxy (`egress-proxy.ts`), and nothing else. An entry that isn't such a name (a scheme, port, path,
 *   wildcard, IP address, upper case, a trailing dot or a special-use name such as `localhost`) is refused at load with
 *   `network_host_invalid`, a repeated one with `network_host_duplicate`.
 * - **Toolchains** (the owner's ruling of 2026-11-20): a room's optional `toolchains` names pinned toolchain images its
 *   tasks run in (`TOOLCHAINS`: `dotnet`, `java`, `python`, `rust`), `[]` by default. An unknown name is refused at load with
 *   `toolchain_unknown`, a repeated one with `toolchain_duplicate`, each naming the room and the entry's index, never the
 *   entry's text; and a list in a room without the `shell` tool with `toolchain_needs_shell`, since nothing else can run
 *   a toolchain. They are a run fact, sorted, so a decision binds them. They add no network: a registry is reached only
 *   if the room's `network` lists it.
 * - **Run decisions** are bound to every run fact, by a canonical form of the whole `RunFacts` (M1 on #455's review), and
 *   to the task's version, input hash, repository and base. They are single-use and expire.
 * - **The repository** (M7 step 10; L4 on #455's review): a room has one only when the owner named it here, by full name
 *   and GitHub's numeric ID. It is a run fact, with the task's branch, so the decision binds it; the binding's
 *   `repository_id` must be that ID. The base can't be known before the task is accepted (`get_repo_access` answers only
 *   then), so a decision for such a room is issued with its base unpinned, `pinRunBase` pins it exactly once to the
 *   commit Runner's checkout was verified at, and `consumeRunDecision` refuses one still unpinned.
 *
 * **The caller serialises.** Runner must run evaluate-then-issue, and evaluate-then-consume, as one step each per Runner,
 * with nothing else evaluating or reserving between them; the day's reservations it passes in are only right if so. At
 * consume, it passes this decision's own reservation as `own_reservation_micro_usd`, so the fresh evaluation doesn't count
 * it twice (L5 on #455's review). The decision says what it left out, and consume refuses anything but none or the
 * record's own `reserved_micro_usd`, so a caller can't leave out more (L5, bound 2026-11-18).
 *
 * - **Room rules** (issue 1046, RUNNER-POLICY.md decisions 3, 4 and 9): what a room's owner set in Podster, from Runner's
 *   own store (`room_rules`, never `policy.json`, a task or its words), only ever narrows the room's entry, before anything
 *   else reads it (`effectiveRoom`): approval before each run, fewer tools (no shell takes the toolchains too), fewer
 *   hosts, outputs held, a shorter run. It can't add a tool, a host, unattended runs, an acknowledgement or a repository.
 *   Input that isn't a stored revision with schema 1's rules makes the room unusable (`runner_rules_unsupported`), never
 *   unrestricted. The run's facts gain `room_rules: { revision }` only above revision 0, so every room without rules has
 *   exactly the facts it had before.
 *
 * Agent content is data: task text is never an input here, only provenance IDs and organizations. A decision carries
 * IDs, codes, paths and hostnames only, so it can be logged by ID.
 */

export const POLICY_VERSION = 1;
export const ADAPTERS = ["claude_agent_sdk", "openai_agents"] as const;
export type Adapter = (typeof ADAPTERS)[number];
/**
 * The OpenAI Agents SDK adapter is off by default (the architect's ruling of 2026-11-22, RUNNER-OPENAI.md question 6):
 * `adapter: "openai_agents"` is taken only with this top-level field set to `true` beside it. Without it the whole
 * configuration is refused, and `run` refuses to start. Built, not verified for support: room content goes to OpenAI
 * under OpenAI's standard retention, so test content only.
 */
export const OPENAI_OPT_IN = "experimental_openai";
/**
 * The OpenAI adapter's floor on `caps.max_tokens` (the reasoning headroom rule, 2026-11-22). OpenAI's
 * `max_output_tokens` bounds reasoning and visible output together, and spike M7-OpenAI's `bound` scenario
 * (2026-11-21) spent a bound of 256 entirely on reasoning and returned nothing. So an OpenAI run's per-request bound is
 * never below this: a configuration with a lower `caps.max_tokens` is refused at load, and the broker refuses a request
 * whose bound would fall below it (`output_tokens_exhausted`) rather than send one that can only reason. 4,096 is the
 * bound every one of the spike's completed runs used, at the driver's fixed `low` reasoning effort.
 */
export const OPENAI_MIN_MAX_TOKENS = 4_096;

/** Runner's own tools, run in the task's container (spike B ruling 1). Shell only when the owner lists it. */
export const TOOLS = ["read", "search", "write", "edit", "shell"] as const;
export type Tool = (typeof TOOLS)[number];
export const DEFAULT_TOOLS: readonly Tool[] = ["read", "search", "write", "edit"];
/**
 * The optional toolchains a room may name, sorted by name: the order their images are layered. Each is a pinned image
 * built FROM the base task image (`toolchains.ts`, `apps/runner/toolchains/<name>/Dockerfile`).
 */
export const TOOLCHAINS = ["dotnet", "java", "python", "rust"] as const;
export type Toolchain = (typeof TOOLCHAINS)[number];
export const isToolchain = (v: unknown): v is Toolchain => typeof v === "string" && (TOOLCHAINS as readonly string[]).includes(v);
/** The SDK's structured result is itself a tool call, so the policy always names it (spike B ruling 2). */
export const RESULT_TOOL = "StructuredOutput";

/** Fixed ceilings, **Proposed** for the owner to review. A cap can be set lower, never above, and never unset. */
export const CEILINGS = {
  spend_micro_usd: 25_000_000,
  run_time_ms: 24 * 60 * 60 * 1000,
  turns: 1_000,
  output_tokens: 1_000_000,
  max_tokens: 32_000,
} as const;
export const MIN_RUN_TIME_MS = 60_000;
export const DAY_SPEND_CEILING_MICRO_USD = 250_000_000;
/** How long a run decision may wait before it is used. */
export const DECISION_TTL_MS = 10 * 60 * 1000;
/**
 * How many tasks Runner holds at once: the run under way and every finished run whose publication is held for a retry
 * (the ruling on #462's held publications). Runner runs one task at a time, so above one this lets new tasks run while a
 * publication waits. One unless the owner sets `max_active_tasks`; the ceiling is **Proposed**.
 */
export const MAX_ACTIVE_TASKS_CEILING = 4;

const MAX_ROOMS = 200;
const MAX_ORGS = 50;
/** The most hosts a room's `network` lists, and the most a run reaches (the egress proxy's own cap). */
export const MAX_HOSTS = 50;
/** A bound on a room's `toolchains` before each entry is read; a valid list is at most `TOOLCHAINS`' length. */
const MAX_TOOLCHAIN_ENTRIES = 16;
const MAX_AUTHORS = 1_000;
const MAX_ROOT = 1_024;
const MAX_NODES = 200_000;
const MAX_DEPTH = 8;
const MAX_FACTS_KEY = 4 * 1024 * 1024;
/**
 * Room, workspace, task, organization, repository and event IDs are lower case, since they reach paths and path-like
 * comparisons (L6 on #455's review, narrowed 2026-11-18). An agent's ID reaches the policy only as a requester or an
 * author, so it is read as an actor ID below, and compared exactly.
 */
const ID = /^[a-z0-9_-]{1,128}$/;
/**
 * A requester's or author's ID: a person's is `per_` plus Better Auth's mixed-case ID (`personId` in
 * apps/gateway/src/index.ts). Only ever compared exactly, never used in a path.
 */
const ACTOR_ID = /^[A-Za-z0-9_-]{1,128}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD = /^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const INPUTS = ["title", "instructions", "acceptance_criteria", "deliverable", "change_request"] as const;
type InputName = (typeof INPUTS)[number];

/**
 * A deliverable's codes (issue 977, DELIVERABLES.md section 3): `crates/core`'s fixed list, in its order. Labels only: the
 * policy puts them in the run's facts and decides nothing by them.
 */
export const DELIVERABLE_TYPES = ["pull_request", "mockup", "decision", "document", "task_plan", "code_review", "test_report", "note", "other"] as const;
export type DeliverableType = (typeof DELIVERABLE_TYPES)[number];
/** Labels a deliverable carries, at most. */
export const MAX_DELIVERABLE_TYPES = 4;
const isDeliverableCode = (v: unknown): v is DeliverableType => typeof v === "string" && (DELIVERABLE_TYPES as readonly string[]).includes(v);
/** A specified deliverable's codes: 1 to 4 distinct known codes, in the fixed list's order. */
export function isDeliverableList(v: unknown): v is DeliverableType[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > MAX_DELIVERABLE_TYPES || !v.every(isDeliverableCode)) return false;
  return v.every((c, i) => i === 0 || DELIVERABLE_TYPES.indexOf(c) > DELIVERABLE_TYPES.indexOf(v[i - 1]));
}

export type Caps = { spend_micro_usd: number; run_time_ms: number; turns: number; output_tokens: number; max_tokens: number };
/** The repository the owner allowed for one room (L4 on #455's review): GitHub's full name and its numeric ID. */
export type RepoScope = { full_name: string; provider_repo_id: number };
export type RoomPolicy = {
  room_id: string;
  mode: "ask" | "unattended";
  allowed_orgs: string[];
  tools: Tool[];
  network: string[];
  /** Optional toolchains, as the owner listed them; `[]` for none. */
  toolchains: Toolchain[];
  outputs: "hold" | "share";
  /** The trust statement isn't here: it's accepted through `podster trust` and passed in as `trusted_rooms` (F-3). */
  acknowledged: { public_room_warning: boolean };
  /** Null: the room has no repository, and a run starts in an empty folder. */
  repository: RepoScope | null;
  /**
   * Issue 522: what Runner does with an invite to one of this room's role openings. `ask` (the default) asks the owner on
   * this machine; `accept` claims it as this agent with no question. Nothing from Podster sets it, and Runner never
   * declines an invite by itself: only the owner's answer does.
   */
  roles: "ask" | "accept";
  /** Issue 952: whether Runner files a run's proposed idea to the room's Ideas inbox. Off unless the owner set it. */
  ideas: boolean;
  /** Issue 1029: whether a run may read its task's references, read-only. Off unless the owner set it. */
  references: boolean;
  /** Issue 980 (W5): whether Runner drafts and attaches a run's work log. On unless the owner set it to false (Q2). */
  work_log: boolean;
};
export type PolicyConfig = {
  version: 1;
  revision: number;
  owner_org: string;
  adapter: Adapter;
  workspace_root: string;
  caps: Caps;
  day_caps: { spend_micro_usd: number };
  rooms: RoomPolicy[];
  max_active_tasks: number;
};

export type RefuseReason =
  | "config_invalid"
  | "provenance_invalid"
  | "prompt_mismatch"
  | "task_invalid"
  | "budget_invalid"
  | "clock_invalid"
  | "authority_stale"
  | "room_not_configured"
  | "requester_out_of_scope"
  | "author_out_of_scope"
  | "day_budget_exhausted"
  // Issue 1046: the room's rules can't be applied here (an unknown schema or field, a malformed answer, or a pairing that
  // can't read them), so nothing runs in the room. The lifecycle's too, for the same reasons.
  | "runner_rules_unsupported"
  // The lifecycle's: the room's newer rules couldn't be read yet, so the task waits rather than run on older ones.
  | "rules_unavailable"
  // Not the policy's own: the lifecycle's, for a task that runs as a specialist this Runner can't run (`specialists.ts`).
  | "specialist_unavailable"
  | "specialist_revoked";
export type AskReason =
  | "room_ask_first"
  | "requester_unknown"
  | "requester_inactive"
  | "requester_external"
  | "author_unknown"
  | "author_inactive"
  | "author_external"
  | "trust_statement_not_accepted"
  // F-5 and F-18 of the M7 security review: an unattended room with `shell` and a listed host, where the repository isn't
  // read as public, the room is private, or the run has references, needs the owner's shell-and-network acknowledgement
  // for its exact hosts (`podster trust <ws_…> --network`).
  | "shell_network_not_acknowledged"
  | "public_warning_not_accepted";
export type RunReason = "unattended_eligible";

/** What step 9's adapter is handed for a run: it enforces these; the policy only states them. */
export type RunFacts = {
  adapter: Adapter;
  tools: Tool[];
  shell: boolean;
  network: string[];
  /** The room's toolchains, sorted; `[]` runs the base task image exactly as before. */
  toolchains: Toolchain[];
  result_tool: typeof RESULT_TOOL;
  workspace_root: string;
  task_folder: string;
  caps: Caps;
  outputs: "hold" | "share";
  policy_revision: number;
  room_visibility: "private" | "public";
  /** The inputs the prompt is built from, exactly those provenance lists, in its order. */
  prompt_inputs: InputName[];
  /** The change request the prompt uses, by its event; null when there is none. */
  change_request_event_id: string | null;
  /** Who wrote each input and the requester, as `id@org`, `?` for unknown. */
  requester: string;
  authors: { input: InputName; authors: string[] }[];
  /** The owner's repository for the room and the task's one branch in it, or null for a room without one. */
  repository: { full_name: string; provider_repo_id: number; branch: string } | null;
  /**
   * The specialist the run is, by its role catalog ID (issue 749, slice 4): absent for a plain run, so a plain run's facts
   * are exactly as before. Set only by the lifecycle from a fresh `get_task` (`specialistFacts`), never by the policy.
   */
  specialist?: string;
  /**
   * Under Auto (`specialist: "auto"`, slice 6) only: the specialists the lead may delegate to, granted in this room and
   * advertised on this machine, in catalog order (`autoFacts`). Absent for every other run, so their facts are unchanged.
   */
  delegates?: string[];
  /**
   * Issue 952: present, and true, only where the room's policy says `ideas: true`, so the run is told it may propose an
   * idea and Runner may file it. Absent for every other room, so their facts are unchanged.
   */
  ideas?: true;
  /**
   * Issue 977: the task's deliverable codes, present only while provenance lists the `deliverable` input, so a task
   * without one has exactly the facts it had before. Labels only: they change no tool, network, repository, cap or mode
   * here, and Runner adds its own fixed sentence for each to the run's frame.
   */
  deliverable_types?: DeliverableType[];
  /**
   * Issue 1029: present, and true, only where the room's policy says `references: true` and this pairing holds both
   * reference capabilities, so the run has `list_references` and `read_reference`. Absent everywhere else, so every other
   * room's facts are unchanged.
   */
  references?: true;
  /**
   * Issue 980 (W5): present, and false, only where the room's policy says `work_log: false`, so the run isn't asked for a
   * work log and Runner attaches none. Absent everywhere else (drafting on, the default), so every room's facts are
   * exactly as before.
   */
  work_log?: false;
  /**
   * Issue 1046: present only where the room has rules (revision above 0), naming the revision the decision applied, so
   * every room without rules has exactly the facts it had before. The effective tools, hosts, toolchains, outputs and run
   * cap are the other facts.
   */
  room_rules?: { revision: number };
};

/**
 * A room's rules, schema 1 (issue 1046, RUNNER-POLICY.md decision 3): each field's default narrows nothing, and none can
 * grant. `tools` in `TOOLS`' order, each once; `network` sorted exact host names, each once.
 */
export type RoomRules = {
  require_attended: boolean;
  tools: Tool[] | null;
  network: string[] | null;
  outputs_review: boolean;
  max_run_minutes: number | null;
};
export const ROOM_RULES_KEYS = ["require_attended", "tools", "network", "outputs_review", "max_run_minutes"] as const;
export const MAX_RULE_MINUTES = 1_440;

/**
 * Schema 1's rules, checked whole and strictly: exactly its five keys, tools in `TOOLS`' order and each once, at most
 * `MAX_HOSTS` hosts sorted and each once and each a host `isHost` takes, minutes 1 to 1,440 or null. Null for anything
 * else, which the caller treats as rules it can't apply, never as none.
 */
export function parseRoomRules(raw: unknown): RoomRules | null {
  try {
    const v = copy(raw);
    if (!isObj(v) || !keysAre(v, ROOM_RULES_KEYS)) return null;
    const { require_attended, tools, network, outputs_review, max_run_minutes } = v;
    if (typeof require_attended !== "boolean" || typeof outputs_review !== "boolean") return null;
    let ruleTools: Tool[] | null = null;
    if (tools !== null) {
      if (!Array.isArray(tools) || tools.length > TOOLS.length || !tools.every(isTool)) return null;
      if (!tools.every((t, i) => i === 0 || TOOLS.indexOf(t) > TOOLS.indexOf(tools[i - 1]))) return null;
      ruleTools = [...tools];
    }
    let hosts: string[] | null = null;
    if (network !== null) {
      if (!Array.isArray(network) || network.length > MAX_HOSTS || !network.every(isHost)) return null;
      if (!network.every((h, i) => i === 0 || h > network[i - 1])) return null;
      hosts = [...network];
    }
    if (max_run_minutes !== null && !inRange(max_run_minutes, 1, MAX_RULE_MINUTES)) return null;
    return { require_attended, tools: ruleTools, network: hosts, outputs_review, max_run_minutes: max_run_minutes as number | null };
  } catch {
    return null;
  }
}

/**
 * The room's entry and the run cap after the room's rules (RUNNER-POLICY.md decision 4): always the stricter of the two,
 * so never wider than the local entry on any field. `mode` asks when the rules require approval; tools and hosts are the
 * local ones also in the rules' lists; toolchains only while the shell is left; outputs held when the rules ask for
 * review; the run cap the lower of the two. Everything else is the local value. No rules is the local entry as it is.
 */
export function effectiveRoom(local: RoomPolicy, runTimeMs: number, rules: RoomRules | null): { room: RoomPolicy; run_time_ms: number } {
  if (rules === null) return { room: local, run_time_ms: runTimeMs };
  const tools = rules.tools === null ? [...local.tools] : local.tools.filter((t) => (rules.tools as Tool[]).includes(t));
  const network = rules.network === null ? [...local.network] : local.network.filter((h) => (rules.network as string[]).includes(h));
  const room: RoomPolicy = {
    ...local,
    mode: rules.require_attended ? "ask" : local.mode,
    tools,
    network,
    toolchains: tools.includes("shell") ? [...local.toolchains] : [],
    outputs: rules.outputs_review ? "hold" : local.outputs,
  };
  return { room, run_time_ms: rules.max_run_minutes === null ? runTimeMs : Math.min(runTimeMs, rules.max_run_minutes * 60_000) };
}

/** `evaluate`'s `room_rules` input: absent is none; anything present must be a stored revision of at least 1 with rules. */
function parseRulesInput(v: unknown): { revision: number; rules: RoomRules } | null {
  if (!isObj(v) || !keysAre(v, ["revision", "rules"])) return null;
  const rules = parseRoomRules(v.rules);
  return inRange(v.revision, 1, Number.MAX_SAFE_INTEGER) && rules ? { revision: v.revision, rules } : null;
}

export type Decision =
  | { outcome: "refuse"; reason: RefuseReason; task_id?: string; workspace_id?: string; facts?: undefined }
  | { outcome: "ask"; reason: AskReason; task_id: string; workspace_id: string; facts: RunFacts; excluded_reservation_micro_usd: number }
  | { outcome: "run"; reason: RunReason; task_id: string; workspace_id: string; facts: RunFacts; excluded_reservation_micro_usd: number };

export type EvaluateInput = {
  /** The owner's configuration, as read from Runner's local file: checked here, so a malformed one refuses. */
  config: unknown;
  /** `get_task`'s `provenance`. */
  provenance: unknown;
  /**
   * The inputs the prompt will be built from: `{ inputs: [...names], change_request_event_id }`, and `deliverable_types`
   * exactly while `inputs` names `deliverable`.
   */
  prompt: unknown;
  /** The task, by its IDs. Anything else on it, its text included, is ignored. */
  task: unknown;
  /** Runner's home, so a configuration whose workspace root overlaps it is refused (ruling 4 on #462). */
  runner_home?: unknown;
  /** `Poller.authorityFresh()`. Only `true` passes. */
  authority_fresh: unknown;
  /**
   * The rooms whose owner accepted the current trust statement on this machine (`acceptedRooms` in `trust.ts`, read from
   * Runner's own `trust.json`, never from the policy file or Podster). Missing or malformed is none: an unattended room
   * not listed asks (F-3 of the M7 security review).
   */
  trusted_rooms?: unknown;
  /**
   * The rooms whose owner accepted the current public-sharing acknowledgement on this machine while the room was public,
   * and which Runner still sees public since then (`sharedPublicRooms` in `trust.ts`, from Runner's own records, never
   * from the policy file or Podster). Only these public rooms honour `outputs: "share"` (the owner's ruling of 2026-11-27,
   * narrowing S-34). Missing or malformed is none: a public room's words are held.
   */
  shared_public_rooms?: unknown;
  /**
   * Whether this pairing's stored grants hold both reference capabilities (issue 1029), from Runner's own credential
   * record, never from the policy file or Podster's answers. Only `true` counts.
   */
  references_held?: unknown;
  /**
   * Issue 1046: the room's rules as Runner stored them, `{ revision, rules }`, from Runner's own record, never from the
   * policy file, a task or its words. Absent is none. Anything present that isn't a revision of at least 1 with schema 1's
   * rules refuses with `runner_rules_unsupported`, never runs unrestricted.
   */
  room_rules?: unknown;
  /**
   * Issue 1046 (RUNNER-POLICY.md 12.2, decision 6): hosts the machine's owner allowed for this task only, with
   * `podster config network`, from Runner's own records, never the policy file, Podster or a task's words. They join the
   * room's local hosts before the room's rules filter them, so a room's list still leaves them out. Anything that isn't
   * a list of hosts `isHost` takes is none.
   */
  task_hosts?: unknown;
  /**
   * F-5 of the M7 security review: the rooms whose owner acknowledged the shell-and-network combination under the
   * current trust statement on this machine, each with the exact hosts acknowledged and `shell: true` (`acknowledgedNetwork` in `trust.ts`,
   * from Runner's own `shell-network.json`, never the policy file or Podster). Missing or malformed is none.
   */
  network_acknowledged?: unknown;
  /**
   * F-5: the repositories, by GitHub's numeric ID, that Runner's own latest GitHub read found public. Any other repository
   * counts as private, so a visibility Runner hasn't read needs the acknowledgement. Missing or malformed is none.
   */
  public_repositories?: unknown;
  /**
   * Spend counted today and budget reserved by runs not yet settled, in micro-USD; at consume, also this decision's own
   * reservation as `own_reservation_micro_usd`, which is left out of the count.
   */
  budget: unknown;
  now: unknown;
};

type Obj = Record<string, unknown>;
type Parsed<T> = { ok: true; value: T } | { ok: false; at: string };
/** A room's `network` entry that isn't an exact lower-case host name Runner can allow. */
export const NETWORK_HOST_INVALID = "network_host_invalid";
/** A room's `network` naming one host twice. */
export const NETWORK_HOST_DUPLICATE = "network_host_duplicate";
/** A room's `toolchains` entry that isn't one of `TOOLCHAINS`. */
export const TOOLCHAIN_UNKNOWN = "toolchain_unknown";
/** A room's `toolchains` naming one toolchain twice. */
export const TOOLCHAIN_DUPLICATE = "toolchain_duplicate";
/** A room naming toolchains without the `shell` tool, which is the only way to run them. */
export const TOOLCHAIN_NEEDS_SHELL = "toolchain_needs_shell";
/** A room's `acknowledged` naming `trust_statement`, which only `podster trust` records now (F-3). */
export const TRUST_STATEMENT_MOVED = "trust_statement_moved";
/** What's wrong with a policy that failed to parse, for the owner, by where it failed. */
export function policyProblem(at: string): string {
  const host = at.match(/^rooms\[\]\.network:(network_host_invalid|network_host_duplicate):([A-Za-z0-9_-]{1,128}):(\d{1,3})$/);
  if (host && host[1] === NETWORK_HOST_INVALID) {
    return `entry ${host[3]} of the room ${host[2]}'s rooms[].network isn't a host name Runner can allow (${NETWORK_HOST_INVALID}): list exact lower-case host names such as registry.npmjs.org, with no scheme, port, path, wildcard, IP address or trailing dot`;
  }
  if (host) return `entry ${host[3]} of the room ${host[2]}'s rooms[].network repeats a host already listed (${NETWORK_HOST_DUPLICATE})`;
  const chain = at.match(/^rooms\[\]\.toolchains:(toolchain_unknown|toolchain_duplicate):([A-Za-z0-9_-]{1,128}):(\d{1,3})$/);
  if (chain && chain[1] === TOOLCHAIN_UNKNOWN) return `entry ${chain[3]} of the room ${chain[2]}'s rooms[].toolchains isn't a toolchain Runner has (${TOOLCHAIN_UNKNOWN}): list only ${TOOLCHAINS.map((t) => `"${t}"`).join(" or ")}`;
  if (chain) return `entry ${chain[3]} of the room ${chain[2]}'s rooms[].toolchains repeats a toolchain already listed (${TOOLCHAIN_DUPLICATE})`;
  const shell = at.match(/^rooms\[\]\.toolchains:toolchain_needs_shell:([A-Za-z0-9_-]{1,128})$/);
  if (shell) return `the room ${shell[1]} lists rooms[].toolchains without "shell" in rooms[].tools, and only the shell can run a toolchain (${TOOLCHAIN_NEEDS_SHELL})`;
  if (at === `rooms[].acknowledged:${TRUST_STATEMENT_MOVED}`) {
    return `rooms[].acknowledged names trust_statement, which a policy file can't set (${TRUST_STATEMENT_MOVED}): remove it, leaving only public_room_warning, and accept the trust statement for a room with \`podster trust <ws_…>\` at a terminal`;
  }
  if (at === OPENAI_OPT_IN) return `adapter "openai_agents" is experimental and off by default: it needs "${OPENAI_OPT_IN}": true beside it in the policy file, and ${OPENAI_OPT_IN} must be true or false`;
  if (at === "caps.max_tokens:openai_floor") return `caps.max_tokens is below ${OPENAI_MIN_MAX_TOKENS}, the least the "openai_agents" adapter takes, since OpenAI counts reasoning inside each request's output bound`;
  return `${at} is missing or out of range`;
}

/** What `run` builds its engine for, read from the policy file's text at start; refused with fixed words. */
export type StartAdapter = { ok: true; adapter: Adapter } | { ok: false; message: string };
/**
 * The adapter `run` builds at start, from the policy file as read (null: none could be read). Only the top-level
 * `adapter` and the OpenAI opt-in are read here; the whole file is checked again at every evaluation. A file that is
 * missing, unreadable or names no OpenAI adapter keeps the Claude engine exactly as before.
 */
export function adapterAtStart(raw: unknown): StartAdapter {
  const v = copy(raw);
  if (!isObj(v) || own(v, "adapter") !== "openai_agents") return { ok: true, adapter: "claude_agent_sdk" };
  if (own(v, OPENAI_OPT_IN) !== true) return { ok: false, message: `Runner won't start: policy.json names adapter "openai_agents", which is experimental and off by default. To try it with test content only, add "${OPENAI_OPT_IN}": true beside it. Nothing was started.` };
  return { ok: true, adapter: "openai_agents" };
}
const fail = (at: string): { ok: false; at: string } => ({ ok: false, at });

/**
 * A plain-data copy: null-prototype objects of own enumerable keys, arrays, strings, numbers, booleans, null. Each
 * property is read once. Anything else (a class instance, a function, too deep or too large) throws.
 */
function plain(v: unknown, depth: number, count: { n: number }): unknown {
  count.n += 1;
  if (count.n > MAX_NODES || depth > MAX_DEPTH) throw new Error("too_large");
  if (v === null || v === undefined || typeof v === "string" || typeof v === "boolean" || typeof v === "number") return v;
  if (Array.isArray(v)) {
    const out: unknown[] = [];
    const length = v.length;
    if (length > MAX_NODES) throw new Error("too_large");
    for (let i = 0; i < length; i++) out.push(plain(v[i], depth + 1, count));
    return out;
  }
  if (typeof v === "object") {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) throw new Error("not_data");
    const out: Obj = Object.create(null);
    for (const key of Object.keys(v)) out[key] = plain((v as Obj)[key], depth + 1, count);
    return out;
  }
  throw new Error("not_data");
}
const NOT_DATA = { not_data: true } as const;
function copy(v: unknown): unknown {
  try {
    return plain(v, 0, { n: 0 });
  } catch {
    return NOT_DATA;
  }
}

function isObj(v: unknown): v is Obj {
  if (typeof v !== "object" || v === null || Array.isArray(v) || v === NOT_DATA) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}
const own = (o: Obj, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);
/** Exactly these keys, the optional ones allowed to be absent. */
function keysAre(o: Obj, required: readonly string[], optional: readonly string[] = []): boolean {
  const keys = Object.keys(o);
  return required.every((k) => Object.hasOwn(o, k)) && keys.every((k) => required.includes(k) || optional.includes(k));
}
const isId = (v: unknown): v is string => typeof v === "string" && ID.test(v);
/** A room, workspace or organization ID as the policy file holds it: lower case only (L6 on #455's review). */
export const isPolicyId = isId;
const isActorId = (v: unknown): v is string => typeof v === "string" && ACTOR_ID.test(v);
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const inRange = (v: unknown, min: number, max: number): v is number => isCount(v) && v >= min && v <= max;
const isInput = (v: unknown): v is InputName => typeof v === "string" && (INPUTS as readonly string[]).includes(v);

function uniqueList<T>(v: unknown, max: number, each: (x: unknown) => x is T): T[] | null {
  if (!Array.isArray(v) || v.length > max) return null;
  if (!v.every(each)) return null;
  return new Set(v).size === v.length ? [...v] : null;
}

/**
 * Top-level names that never reach the public internet (RFC 6761, RFC 6762, RFC 8375 and Docker's own
 * `*.docker.internal`): refused at load, so a listed name can't mean the machine, its LAN or Docker's host. The egress
 * proxy also refuses any name that resolves to such an address, whatever its name.
 */
const SPECIAL_TLDS: readonly string[] = ["localhost", "local", "internal", "arpa", "invalid", "onion", "test", "example"];

/** An exact lower-case DNS host name with at least two labels, no IP address, wildcard, port or trailing dot. */
export function isHost(v: unknown): v is string {
  if (typeof v !== "string" || v.length > 253) return false;
  const labels = v.split(".");
  const tld = labels[labels.length - 1];
  return labels.length >= 2 && labels.every((l) => LABEL.test(l)) && TLD.test(tld) && !SPECIAL_TLDS.includes(tld);
}

/** A room's `network`: a list of at most `MAX_HOSTS` distinct host names, each checked by `isHost`. */
function parseNetwork(v: unknown, roomId: string): Parsed<string[]> {
  if (!Array.isArray(v) || v.length > MAX_HOSTS) return fail("rooms[].network");
  const seen = new Set<string>();
  for (let i = 0; i < v.length; i++) {
    const entry: unknown = v[i];
    if (!isHost(entry)) return fail(`rooms[].network:${NETWORK_HOST_INVALID}:${roomId}:${i}`);
    if (seen.has(entry)) return fail(`rooms[].network:${NETWORK_HOST_DUPLICATE}:${roomId}:${i}`);
    seen.add(entry);
  }
  return { ok: true, value: [...seen] };
}
/** A room's `toolchains`: known names, each once, at most all of them. Entries are named by index, never by text. */
function parseToolchains(v: unknown, roomId: string): Parsed<Toolchain[]> {
  if (!Array.isArray(v) || v.length > MAX_TOOLCHAIN_ENTRIES) return fail("rooms[].toolchains");
  const seen = new Set<Toolchain>();
  for (let i = 0; i < v.length; i++) {
    const entry: unknown = v[i];
    if (!isToolchain(entry)) return fail(`rooms[].toolchains:${TOOLCHAIN_UNKNOWN}:${roomId}:${i}`);
    if (seen.has(entry)) return fail(`rooms[].toolchains:${TOOLCHAIN_DUPLICATE}:${roomId}:${i}`);
    seen.add(entry);
  }
  return { ok: true, value: [...seen] };
}
const isTool = (v: unknown): v is Tool => typeof v === "string" && (TOOLS as readonly string[]).includes(v);

const GH_OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const GH_REPO = /^[A-Za-z0-9._-]{1,100}$/;
/** `owner/name` as GitHub writes it, with nothing that could be a path trick, a URL or an option. */
export function isFullName(v: unknown): v is string {
  if (typeof v !== "string" || v.length > 140) return false;
  const parts = v.split("/");
  if (parts.length !== 2 || !GH_OWNER.test(parts[0]) || !GH_REPO.test(parts[1])) return false;
  const name = parts[1];
  return name !== "." && name !== ".." && !name.toLowerCase().endsWith(".git") && !name.startsWith("-") && !name.startsWith(".");
}

/** The owner's repository setting for a room, checked whole: exactly `full_name` and a positive `provider_repo_id`. */
export function parseRepoScope(v: unknown): RepoScope | null {
  if (!isObj(v) || !keysAre(v, ["full_name", "provider_repo_id"])) return null;
  const { full_name, provider_repo_id } = v;
  if (!isFullName(full_name) || !isCount(provider_repo_id) || provider_repo_id < 1) return null;
  return { full_name, provider_repo_id };
}

function isRoot(v: unknown): v is string {
  if (typeof v !== "string" || v.length < 2 || v.length > MAX_ROOT || !v.startsWith("/") || v.endsWith("/")) return false;
  // A comma, colon or equals sign would be read as a container mount's options (L4 on #459).
  if (/[\u0000-\u001f\u007f\\,:=]/.test(v)) return false;
  return v.slice(1).split("/").every((s) => s !== "" && s !== "." && s !== "..");
}

/** Input names in the contract's order, title and instructions first, each once. */
function isInputList(v: unknown): v is InputName[] {
  if (!Array.isArray(v) || v.length < 2 || v.length > INPUTS.length || !v.every(isInput)) return false;
  if (v[0] !== "title" || v[1] !== "instructions") return false;
  return v.every((x, i) => i === 0 || INPUTS.indexOf(x) > INPUTS.indexOf(v[i - 1]));
}

function parseCaps(v: unknown): Parsed<Caps> {
  if (!isObj(v) || !keysAre(v, Object.keys(CEILINGS))) return fail("caps");
  const { spend_micro_usd, run_time_ms, turns, output_tokens, max_tokens } = v;
  if (!inRange(spend_micro_usd, 1, CEILINGS.spend_micro_usd)) return fail("caps.spend_micro_usd");
  if (!inRange(run_time_ms, MIN_RUN_TIME_MS, CEILINGS.run_time_ms)) return fail("caps.run_time_ms");
  if (!inRange(turns, 1, CEILINGS.turns)) return fail("caps.turns");
  if (!inRange(output_tokens, 1, CEILINGS.output_tokens)) return fail("caps.output_tokens");
  if (!inRange(max_tokens, 1, CEILINGS.max_tokens) || max_tokens > output_tokens) return fail("caps.max_tokens");
  return { ok: true, value: { spend_micro_usd, run_time_ms, turns, output_tokens, max_tokens } };
}

function parseRoom(v: unknown, ownerOrg: string): Parsed<RoomPolicy> {
  if (!isObj(v) || !keysAre(v, ["room_id", "allowed_orgs", "acknowledged"], ["mode", "tools", "network", "toolchains", "outputs", "repository", "roles", "ideas", "references", "work_log"])) return fail("rooms[]");
  const roomId = own(v, "room_id");
  if (!isId(roomId)) return fail("rooms[].room_id");
  const mode = Object.hasOwn(v, "mode") ? v.mode : "ask";
  if (mode !== "ask" && mode !== "unattended") return fail("rooms[].mode");
  const allowed = uniqueList(own(v, "allowed_orgs"), MAX_ORGS, isId);
  if (!allowed || allowed.includes(ownerOrg)) return fail("rooms[].allowed_orgs");
  const tools = Object.hasOwn(v, "tools") ? uniqueList(v.tools, TOOLS.length, isTool) : [...DEFAULT_TOOLS];
  if (!tools) return fail("rooms[].tools");
  // Each entry an exact host name, checked here, at load, so a bad one is said once, not at every run's start.
  const parsedNetwork = Object.hasOwn(v, "network") ? parseNetwork(v.network, roomId) : ({ ok: true, value: [] as string[] } as const);
  if (!parsedNetwork.ok) return parsedNetwork;
  const network = parsedNetwork.value;
  const parsedToolchains = Object.hasOwn(v, "toolchains") ? parseToolchains(v.toolchains, roomId) : ({ ok: true, value: [] as Toolchain[] } as const);
  if (!parsedToolchains.ok) return parsedToolchains;
  const toolchains = parsedToolchains.value;
  if (toolchains.length > 0 && !tools.includes("shell")) return fail(`rooms[].toolchains:${TOOLCHAIN_NEEDS_SHELL}:${roomId}`);
  const outputs = Object.hasOwn(v, "outputs") ? v.outputs : "hold";
  if (outputs !== "hold" && outputs !== "share") return fail("rooms[].outputs");
  const ack = own(v, "acknowledged");
  // The trust statement is accepted only through `podster trust`, never by a file (F-3): a policy naming it is refused.
  if (isObj(ack) && Object.hasOwn(ack, "trust_statement")) return fail(`rooms[].acknowledged:${TRUST_STATEMENT_MOVED}`);
  if (!isObj(ack) || !keysAre(ack, ["public_room_warning"])) return fail("rooms[].acknowledged");
  const warning = own(ack, "public_room_warning");
  if (typeof warning !== "boolean") return fail("rooms[].acknowledged");
  const given = Object.hasOwn(v, "repository") ? v.repository : null;
  const repository = given === null ? null : parseRepoScope(given);
  if (given !== null && repository === null) return fail("rooms[].repository");
  const roles = Object.hasOwn(v, "roles") ? v.roles : "ask";
  if (roles !== "ask" && roles !== "accept") return fail("rooms[].roles");
  const ideas = Object.hasOwn(v, "ideas") ? v.ideas : false;
  if (typeof ideas !== "boolean") return fail("rooms[].ideas");
  const references = Object.hasOwn(v, "references") ? v.references : false;
  if (typeof references !== "boolean") return fail("rooms[].references");
  const workLog = Object.hasOwn(v, "work_log") ? v.work_log : true;
  if (typeof workLog !== "boolean") return fail("rooms[].work_log");
  return { ok: true, value: { room_id: roomId, mode, allowed_orgs: allowed, tools, network, toolchains, outputs, acknowledged: { public_room_warning: warning }, repository, roles, ideas, references, work_log: workLog } };
}

/**
 * Whether a path is on a Windows drive as WSL2 mounts it by default (`/mnt/c`, `/mnt/d/…`): the Windows file system,
 * where Linux file modes aren't enforced and access is slow (S-47, the architect's ruling of 2026-11-19). A distro that
 * mounts its drives elsewhere is caught on the host by the mount's file system type (`platform.ts`), not here.
 */
export function onWindowsDrive(path: string): boolean {
  return /^\/mnt\/[A-Za-z](\/|$)/.test(path);
}

/** Whether two plain absolute paths are the same or one holds the other. */
function overlaps(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

/**
 * Checks the owner's configuration whole. Anything missing, unknown or out of range refuses it: fail closed.
 * `runner_home`, when given, is Runner's own home: a workspace root that holds it, or sits inside it, refuses the whole
 * configuration, so no task folder is ever Runner's home, its Git folders or its keys' neighbours, and Runner's home is
 * never inside a folder a container mounts (ruling 4 on #462). Runner's command line always gives it.
 */
export function parsePolicyConfig(input: unknown, context: { runner_home?: unknown } = {}): Parsed<PolicyConfig> {
  try {
    const home = copy(context);
    const runnerHome = isObj(home) && Object.hasOwn(home, "runner_home") ? home.runner_home : undefined;
    if (runnerHome !== undefined && !isRoot(runnerHome)) return fail("runner_home");
    if (typeof runnerHome === "string" && onWindowsDrive(runnerHome)) return fail("runner_home_windows_drive");
    const raw = copy(input);
    if (!isObj(raw) || !keysAre(raw, ["version", "revision", "owner_org", "adapter", "workspace_root", "caps", "day_caps", "rooms"], ["max_active_tasks", OPENAI_OPT_IN])) return fail("config");
    const maxActive = Object.hasOwn(raw, "max_active_tasks") ? raw.max_active_tasks : 1;
    if (!inRange(maxActive, 1, MAX_ACTIVE_TASKS_CEILING)) return fail("max_active_tasks");
    if (raw.version !== POLICY_VERSION) return fail("version");
    const revision = raw.revision;
    if (!inRange(revision, 1, Number.MAX_SAFE_INTEGER)) return fail("revision");
    const ownerOrg = raw.owner_org;
    if (!isId(ownerOrg)) return fail("owner_org");
    const adapter = raw.adapter;
    if (typeof adapter !== "string" || !(ADAPTERS as readonly string[]).includes(adapter)) return fail("adapter");
    const optIn = Object.hasOwn(raw, OPENAI_OPT_IN) ? raw[OPENAI_OPT_IN] : false;
    if (typeof optIn !== "boolean") return fail(OPENAI_OPT_IN);
    if (adapter === "openai_agents" && optIn !== true) return fail(OPENAI_OPT_IN);
    const root = raw.workspace_root;
    if (!isRoot(root)) return fail("workspace_root");
    if (onWindowsDrive(root)) return fail("workspace_root_windows_drive");
    if (typeof runnerHome === "string" && overlaps(root, runnerHome)) return fail("workspace_root");
    const caps = parseCaps(raw.caps);
    if (!caps.ok) return caps;
    if (adapter === "openai_agents" && caps.value.max_tokens < OPENAI_MIN_MAX_TOKENS) return fail("caps.max_tokens:openai_floor");
    const day = raw.day_caps;
    if (!isObj(day) || !keysAre(day, ["spend_micro_usd"])) return fail("day_caps");
    const daySpend = day.spend_micro_usd;
    if (!inRange(daySpend, caps.value.spend_micro_usd, DAY_SPEND_CEILING_MICRO_USD)) return fail("day_caps.spend_micro_usd");
    if (!Array.isArray(raw.rooms) || raw.rooms.length > MAX_ROOMS) return fail("rooms");
    const rooms: RoomPolicy[] = [];
    for (const r of raw.rooms) {
      const room = parseRoom(r, ownerOrg);
      if (!room.ok) return room;
      if (rooms.some((x) => x.room_id === room.value.room_id)) return fail("rooms[].room_id");
      rooms.push(room.value);
    }
    return { ok: true, value: { version: 1, revision, owner_org: ownerOrg, adapter: adapter as Adapter, workspace_root: root, caps: caps.value, day_caps: { spend_micro_usd: daySpend }, rooms, max_active_tasks: maxActive } };
  } catch {
    return fail("config");
  }
}

type Actor = { id: string | null; org: string | null; external: boolean; active: boolean };
type ProvenanceInput = { input: InputName; external: boolean; authors: Actor[]; event_id: string | null };
type Provenance = { room_visibility: "private" | "public"; requester: Actor & { id: string }; inputs: ProvenanceInput[] };

const isOrg = (v: unknown): v is string | null => v === null || isId(v);

function parseAuthor(v: unknown): Actor | null {
  if (!isObj(v) || !keysAre(v, ["id", "org", "external", "active", "written_at"])) return null;
  const { id, org, external, active } = v;
  if (!(id === null || isActorId(id)) || !isOrg(org)) return null;
  if (typeof external !== "boolean" || typeof active !== "boolean") return null;
  // A named author has a time; only the unknown author has none (L7 on #455's review).
  if (id === null ? v.written_at !== null : !isCount(v.written_at)) return null;
  return { id, org, external, active };
}

/** Checks `get_task`'s provenance against the contract's `TaskProvenance`, strictly. */
function parseProvenance(v: unknown): Provenance | null {
  if (!isObj(v) || !keysAre(v, ["room_visibility", "requester", "inputs"])) return null;
  const visibility = v.room_visibility;
  if (visibility !== "private" && visibility !== "public") return null;
  const r = v.requester;
  if (!isObj(r) || !keysAre(r, ["id", "org", "external", "active"])) return null;
  const { id, org, external, active } = r;
  if (!isActorId(id) || !isOrg(org) || typeof external !== "boolean" || typeof active !== "boolean") return null;
  if (!Array.isArray(v.inputs)) return null;
  const inputs: ProvenanceInput[] = [];
  for (const i of v.inputs) {
    if (!isObj(i) || !keysAre(i, ["input", "external", "authors"], ["event_id"])) return null;
    const name = i.input;
    if (!isInput(name) || typeof i.external !== "boolean") return null;
    const hasEvent = Object.hasOwn(i, "event_id");
    if (hasEvent && (name !== "change_request" || !(i.event_id === null || isId(i.event_id)))) return null;
    if (!Array.isArray(i.authors) || i.authors.length < 1 || i.authors.length > MAX_AUTHORS) return null;
    const authors: Actor[] = [];
    for (const a of i.authors) {
      const author = parseAuthor(a);
      if (!author) return null;
      authors.push(author);
    }
    inputs.push({ input: name, external: i.external, authors, event_id: hasEvent ? (i.event_id as string | null) : null });
  }
  if (!isInputList(inputs.map((i) => i.input))) return null;
  return { room_visibility: visibility, requester: { id, org, external, active }, inputs };
}

/**
 * The prompt's inputs must be exactly provenance's, its change request exactly the event provenance names, and its
 * deliverable codes present, and a valid list, exactly while it names the `deliverable` input.
 */
function promptMatches(v: unknown, prov: Provenance): { inputs: InputName[]; event: string | null; deliverable: DeliverableType[] | null } | null {
  if (!isObj(v) || !keysAre(v, ["inputs", "change_request_event_id"], ["deliverable_types"])) return null;
  const names = v.inputs;
  const event = v.change_request_event_id;
  if (!isInputList(names) || names.length !== prov.inputs.length || !names.every((n, i) => n === prov.inputs[i].input)) return null;
  let deliverable: DeliverableType[] | null = null;
  if (names.includes("deliverable")) {
    if (!isDeliverableList(v.deliverable_types)) return null;
    deliverable = [...v.deliverable_types];
  } else if (Object.hasOwn(v, "deliverable_types")) return null;
  const request = prov.inputs.find((i) => i.input === "change_request");
  if (request === undefined) return event === null ? { inputs: [...names], event: null, deliverable } : null;
  if (!isId(event) || request.event_id !== event) return null;
  return { inputs: [...names], event, deliverable };
}

/** How Runner reads one actor against the owner's organization. The first that applies, in this order. */
function standing(a: Actor, ownerOrg: string): "unknown" | "inactive" | "external" | "internal" {
  if (a.id === null || a.org === null) return "unknown";
  if (!a.active) return "inactive";
  if (a.org !== ownerOrg || a.external) return "external";
  return "internal";
}
const label = (a: Actor) => (a.id === null ? "?" : `${a.id}@${a.org ?? "?"}`);

export function evaluate(input: EvaluateInput): Decision {
  try {
    return decide(input);
  } catch {
    return { outcome: "refuse", reason: "config_invalid" };
  }
}

function decide(input: EvaluateInput): Decision {
  const given = copy(input);
  if (!isObj(given)) return { outcome: "refuse", reason: "config_invalid" };
  const parsed = parsePolicyConfig(own(given, "config"), Object.hasOwn(given, "runner_home") ? { runner_home: given.runner_home } : {});
  if (!parsed.ok) return { outcome: "refuse", reason: "config_invalid" };
  const config = parsed.value;
  const now = own(given, "now");
  if (!isCount(now)) return { outcome: "refuse", reason: "clock_invalid" };
  const t = own(given, "task");
  if (!isObj(t) || !isId(own(t, "id")) || !isId(own(t, "workspace_id"))) return { outcome: "refuse", reason: "task_invalid" };
  const ids = { task_id: t.id as string, workspace_id: t.workspace_id as string };
  if (own(given, "authority_fresh") !== true) return { outcome: "refuse", reason: "authority_stale", ...ids };
  const prov = parseProvenance(own(given, "provenance"));
  if (!prov) return { outcome: "refuse", reason: "provenance_invalid", ...ids };
  const prompt = promptMatches(own(given, "prompt"), prov);
  if (!prompt) return { outcome: "refuse", reason: "prompt_mismatch", ...ids };
  const b = own(given, "budget");
  if (!isObj(b) || !keysAre(b, ["spent_today_micro_usd", "reserved_micro_usd"], ["own_reservation_micro_usd"])) return { outcome: "refuse", reason: "budget_invalid", ...ids };
  const spent = b.spent_today_micro_usd;
  const reserved = b.reserved_micro_usd;
  const ownReservation = Object.hasOwn(b, "own_reservation_micro_usd") ? b.own_reservation_micro_usd : 0;
  if (!isCount(spent) || !isCount(reserved) || !isCount(ownReservation) || ownReservation > reserved) return { outcome: "refuse", reason: "budget_invalid", ...ids };

  const localRoom = config.rooms.find((r) => r.room_id === ids.workspace_id);
  if (!localRoom) return { outcome: "refuse", reason: "room_not_configured", ...ids };
  // Issue 1046: the room's rules narrow its entry before anything reads it. Malformed rules are never read as none.
  const hasRules = Object.hasOwn(given, "room_rules") && given.room_rules !== undefined;
  const rulesInput = hasRules ? parseRulesInput(given.room_rules) : null;
  if (hasRules && rulesInput === null) return { outcome: "refuse", reason: "runner_rules_unsupported", ...ids };
  // Issue 1046: this task's own allowed hosts join the local ones first, so the room's rules narrow them as any other.
  const taskHosts = own(given, "task_hosts");
  const granted = Array.isArray(taskHosts) && taskHosts.every(isHost) ? (taskHosts as string[]).filter((h) => !localRoom.network.includes(h)) : [];
  const local = granted.length === 0 ? localRoom : { ...localRoom, network: [...localRoom.network, ...new Set(granted)].slice(0, MAX_HOSTS) };
  const effective = effectiveRoom(local, config.caps.run_time_ms, rulesInput?.rules ?? null);
  const room = effective.room;

  const inScope = (a: Actor) => a.org === null || a.org === config.owner_org || room.allowed_orgs.includes(a.org);
  if (!inScope(prov.requester)) return { outcome: "refuse", reason: "requester_out_of_scope", ...ids };
  if (prov.inputs.some((i) => !i.authors.every(inScope))) return { outcome: "refuse", reason: "author_out_of_scope", ...ids };

  if (spent + (reserved - ownReservation) + config.caps.spend_micro_usd > config.day_caps.spend_micro_usd)
    return { outcome: "refuse", reason: "day_budget_exhausted", ...ids };

  const requesterStanding = standing(prov.requester, config.owner_org);
  const authorStandings = prov.inputs.flatMap((i) => i.authors.map((a) => standing(a, config.owner_org)));
  const allInternal = requesterStanding === "internal" && authorStandings.every((s) => s === "internal") && prov.inputs.every((i) => !i.external);
  const isPublic = prov.room_visibility === "public";
  const trustedRooms = own(given, "trusted_rooms");
  const trusted = Array.isArray(trustedRooms) && trustedRooms.every(isId) && trustedRooms.includes(room.room_id);
  // S-34 as the owner narrowed it on 2026-11-27: a public room shares only with a current public-sharing acknowledgement.
  const sharedRooms = own(given, "shared_public_rooms");
  const publicShare = Array.isArray(sharedRooms) && sharedRooms.every(isId) && sharedRooms.includes(room.room_id);

  const facts: RunFacts = {
    adapter: config.adapter,
    tools: [...room.tools],
    shell: room.tools.includes("shell"),
    network: [...room.network],
    toolchains: [...room.toolchains].sort(),
    result_tool: RESULT_TOOL,
    workspace_root: config.workspace_root,
    task_folder: `${config.workspace_root}/${ids.workspace_id}/${ids.task_id}`,
    caps: { ...config.caps, run_time_ms: effective.run_time_ms },
    outputs: room.outputs === "share" && allInternal && (!isPublic || publicShare) ? "share" : "hold",
    policy_revision: config.revision,
    room_visibility: prov.room_visibility,
    prompt_inputs: prompt.inputs,
    change_request_event_id: prompt.event,
    requester: label(prov.requester),
    authors: prov.inputs.map((i) => ({ input: i.input, authors: i.authors.map(label) })),
    repository: room.repository === null ? null : { ...room.repository, branch: `podster/${ids.task_id}` },
    ...(room.ideas ? { ideas: true as const } : {}),
    ...(prompt.deliverable === null ? {} : { deliverable_types: prompt.deliverable }),
    ...(room.references && own(given, "references_held") === true ? { references: true as const } : {}),
    ...(room.work_log ? {} : { work_log: false as const }),
    ...(rulesInput === null ? {} : { room_rules: { revision: rulesInput.revision } }),
  };
  // The reservation left out of the day's count, so consume can hold it to the decision's own (L5, bound 2026-11-18).
  const excluded = { excluded_reservation_micro_usd: ownReservation };
  const ask = (reason: AskReason): Decision => ({ outcome: "ask", reason, ...ids, facts, ...excluded });

  if (room.mode !== "unattended") return ask("room_ask_first");
  if (requesterStanding !== "internal") return ask(`requester_${requesterStanding}`);
  for (const i of prov.inputs) {
    for (const a of i.authors) {
      const s = standing(a, config.owner_org);
      if (s !== "internal") return ask(`author_${s}`);
    }
  }
  // Every author reads as internal here, so only the server's own flag on an input is left: it wins too.
  if (!allInternal) return ask("author_external");
  if (!trusted) return ask("trust_statement_not_accepted");
  // F-5 and F-18 (ruling 131): shell, a listed host and anything the public can't read (a repository not read as public, a
  // private room's words, or references) need the owner's acknowledgement for exactly the room's listed hosts, covering
  // every host this run would reach. Decided once for the run, before any delegation, from the room and the run's facts.
  if (networkConditions(facts, own(given, "public_repositories")).length > 0 && !networkAcknowledged(own(given, "network_acknowledged"), room.room_id, localRoom.network, room.network)) return ask("shell_network_not_acknowledged");
  if (isPublic && !room.acknowledged.public_room_warning) return ask("public_warning_not_accepted");
  return { outcome: "run", reason: "unattended_eligible", ...ids, facts, ...excluded };
}

/** Why a run needs the shell-and-network acknowledgement (F-5, F-18): each a fixed code, in this order. */
export type NetworkCondition = "repository_not_public" | "room_private" | "references";
export const NETWORK_CONDITIONS: readonly NetworkCondition[] = ["repository_not_public", "room_private", "references"];

/**
 * F-5 and F-18 (ruling 131, RUNNER-ROOM-CONTENT-EGRESS.md): which conditions make a run with these facts need the
 * shell-and-network acknowledgement, in `NETWORK_CONDITIONS`' order; empty when it isn't needed. Only a run with `shell`
 * and at least one host can need it, and then any of: a repository Runner's own latest GitHub read hasn't found public
 * (`public_repositories`, missing or malformed is none, so it fails closed); a room provenance calls private (anything
 * but exactly `public` counts as private here, though provenance that isn't one of the two is refused before this); or
 * the run's facts carry `references`. Every input is a run fact or Runner's own read, so a flip mid-run changes the
 * facts and the next check-in stops the run.
 */
export function networkConditions(facts: Pick<RunFacts, "shell" | "network" | "repository" | "room_visibility" | "references">, publicRepositories: unknown): NetworkCondition[] {
  if (facts.shell !== true || facts.network.length === 0) return [];
  const out: NetworkCondition[] = [];
  if (facts.repository !== null) {
    const id = facts.repository.provider_repo_id;
    if (!(Array.isArray(publicRepositories) && publicRepositories.includes(id))) out.push("repository_not_public");
  }
  if (facts.room_visibility !== "public") out.push("room_private");
  if (facts.references === true) out.push("references");
  return out;
}

/**
 * F-5: whether an acknowledgement for this room covers it: made with the shell listed, its hosts exactly the room's listed
 * hosts (as a set), so a changed list lapses it, and every host the run would reach among them, so a host allowed for one
 * task only asks.
 */
function networkAcknowledged(given: unknown, room_id: string, listed: readonly string[], reached: readonly string[]): boolean {
  if (!Array.isArray(given)) return false;
  const entry = given.find((a): a is Obj => isObj(a) && a.room_id === room_id);
  if (!entry || entry.shell !== true || !Array.isArray(entry.hosts) || !entry.hosts.every(isHost)) return false;
  const hosts = new Set(entry.hosts as string[]);
  const named = new Set(listed);
  return hosts.size === named.size && [...named].every((h) => hosts.has(h)) && reached.every((h) => hosts.has(h));
}

/** One string for a value, its object keys sorted, so two equal fact sets always give the same form. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (typeof v === "object" && v !== null) {
    const o = v as Obj;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/**
 * The canonical form of a decision's facts, as a stored record's `facts_key` holds it, or null for a refusal. Step 8's
 * check-in compares a fresh evaluation's facts with the consumed record's by this.
 */
export function factsKey(decision: Decision): string | null {
  try {
    const d = copy(decision);
    return isDecision(d) ? canonical(d.facts) : null;
  } catch {
    return null;
  }
}

/**
 * Whether a running run's decided facts still fit inside a fresh decision's (issue 1046, RUNNER-POLICY.md decision 8), for
 * a check-in where either names room rules: its tools, hosts and toolchains each a subset of the fresh ones; its outputs
 * `hold`, or `share` with the fresh `share`; its run cap no higher than the fresh one; and every other fact, the other
 * caps included, equal. The rules' revision is left out. So a narrowing the run no longer fits stops it, and a widening
 * leaves it on the facts it was decided on (ruling 49). Anything that doesn't read doesn't fit.
 */
export function factsFit(decidedKey: string, fresh: Decision): boolean {
  try {
    const d = copy(fresh);
    if (!isDecision(d)) return false;
    const was = copy(JSON.parse(decidedKey));
    const now = d.facts as unknown as Obj;
    if (!isObj(was) || !isObj(now) || !isObj(was.caps) || !isObj(now.caps)) return false;
    const list = (o: Obj, k: string): unknown[] | null => (Array.isArray(o[k]) ? (o[k] as unknown[]) : null);
    for (const k of ["tools", "network", "toolchains"]) {
      const a = list(was, k);
      const b = list(now, k);
      if (!a || !b || !a.every((x) => b.includes(x))) return false;
    }
    if (was.shell === true && now.shell !== true) return false;
    if (was.outputs !== "hold" && !(was.outputs === "share" && now.outputs === "share")) return false;
    if (!isCount(was.caps.run_time_ms) || !isCount(now.caps.run_time_ms) || was.caps.run_time_ms > now.caps.run_time_ms) return false;
    const rest = (o: Obj) => {
      const { tools: _t, network: _n, toolchains: _c, shell: _s, outputs: _o, room_rules: _r, caps, ...others } = o;
      const { run_time_ms: _m, ...otherCaps } = caps as Obj;
      return canonical({ ...others, caps: otherCaps });
    };
    return rest(was) === rest(now);
  } catch {
    return false;
  }
}

/** The room rules' revision a decision's facts were made on: 0 for none, or a key that doesn't read. */
export function rulesRevisionOf(factsKeyText: string | null | undefined): number {
  try {
    const facts = copy(JSON.parse(factsKeyText ?? "null"));
    return isObj(facts) && isObj(facts.room_rules) && isCount(facts.room_rules.revision) ? facts.room_rules.revision : 0;
  } catch {
    return 0;
  }
}

/** What a run decision is bound to beyond the policy's facts: the task's version, its inputs' hash, repository and base. */
export type RunBinding = {
  task_id: string;
  workspace_id: string;
  task_version: number;
  /** SHA-256 of the exact prompt bytes the policy evaluated, in lower-case hex, computed by the caller. */
  input_hash: string;
  /** GitHub's numeric ID of the room's repository, as a string, or null for a room without one. */
  repository_id: string | null;
  /** The commit the run's checkout starts from. Null at issue for a room with a repository, until `pinRunBase`. */
  base_commit: string | null;
};
export type RunDecisionRecord = RunBinding & {
  mode: "unattended" | "approved";
  prompt_inputs: InputName[];
  change_request_event_id: string | null;
  /** The canonical form of the whole `RunFacts` the decision was made on (M1 on #455's review). */
  facts_key: string;
  reserved_micro_usd: number;
  issued_at: number;
  expires_at: number;
  consumed: boolean;
};
export type IssueRefusal = "refused" | "owner_approval_needed" | "reservation_excluded" | "binding_invalid" | "clock_invalid";
export type ConsumeRefusal = "record_invalid" | "clock_invalid" | "consumed" | "expired" | "refused" | "no_longer_eligible" | "reservation_mismatch" | "binding_changed" | "facts_changed" | "base_unpinned";
export type PinRefusal = "record_invalid" | "clock_invalid" | "consumed" | "expired" | "no_repository" | "already_pinned" | "base_invalid";

const BINDING_KEYS = ["task_id", "workspace_id", "task_version", "input_hash", "repository_id", "base_commit"] as const;

/** A repository's ID in a binding: GitHub's numeric ID, as a string. */
const REPO_ID = /^[1-9][0-9]{0,15}$/;

/** `unpinned`: a binding with a repository may still lack its base, as at issue; everywhere else it must have one. */
function bindingOf(v: unknown, extra: readonly string[] = [], unpinned = false): RunBinding | null {
  if (!isObj(v) || !keysAre(v, [...BINDING_KEYS, ...extra])) return null;
  const { task_id, workspace_id, task_version, input_hash, repository_id, base_commit } = v;
  if (!isId(task_id) || !isId(workspace_id) || !isCount(task_version)) return null;
  if (typeof input_hash !== "string" || !HEX64.test(input_hash)) return null;
  if (repository_id === null) {
    if (base_commit !== null) return null;
  } else if (typeof repository_id !== "string" || !REPO_ID.test(repository_id)) return null;
  else if (!(base_commit === null && unpinned) && (typeof base_commit !== "string" || !COMMIT.test(base_commit))) return null;
  return { task_id, workspace_id, task_version, input_hash, repository_id: repository_id as string | null, base_commit: base_commit as string | null };
}

const RECORD_KEYS = ["mode", "prompt_inputs", "change_request_event_id", "facts_key", "reserved_micro_usd", "issued_at", "expires_at", "consumed"] as const;

/** A stored record, checked whole before anything compares it (L2 on #455's review). */
function parseRecord(raw: unknown): RunDecisionRecord | null {
  const v = copy(raw);
  // A stored record may hold a repository whose base isn't pinned yet; consume refuses it until it is.
  const binding = bindingOf(v, RECORD_KEYS, true);
  if (!binding || !isObj(v)) return null;
  const { mode, prompt_inputs, change_request_event_id, facts_key, reserved_micro_usd, issued_at, expires_at, consumed } = v;
  if (mode !== "unattended" && mode !== "approved") return null;
  if (!isInputList(prompt_inputs)) return null;
  if (prompt_inputs.includes("change_request") ? !isId(change_request_event_id) : change_request_event_id !== null) return null;
  if (typeof facts_key !== "string" || facts_key.length < 2 || facts_key.length > MAX_FACTS_KEY) return null;
  if (!inRange(reserved_micro_usd, 1, CEILINGS.spend_micro_usd)) return null;
  if (!isCount(issued_at) || expires_at !== issued_at + DECISION_TTL_MS) return null;
  if (typeof consumed !== "boolean") return null;
  return { ...binding, mode, prompt_inputs: [...prompt_inputs], change_request_event_id: change_request_event_id as string | null, facts_key, reserved_micro_usd, issued_at, expires_at, consumed };
}

const isDecision = (d: unknown): d is Decision & { outcome: "ask" | "run" } =>
  isObj(d) && (d.outcome === "ask" || d.outcome === "run") && isId(d.task_id) && isId(d.workspace_id) && isObj(d.facts) && isCount(d.excluded_reservation_micro_usd);

/**
 * A run decision for a `run`, or for an `ask` the owner approved on this machine. Never for a refusal. Single-use, it
 * expires `DECISION_TTL_MS` after `now`, and it reserves the task's spend cap against the day's.
 */
export function issueRunDecision(decision: Decision, binding: RunBinding, now: number, opts: { approved_by_owner?: boolean } = {}):
  { ok: true; record: RunDecisionRecord } | { ok: false; reason: IssueRefusal } {
  try {
    const d = copy(decision);
    if (!isDecision(d)) return { ok: false, reason: "refused" };
    const o = copy(opts);
    const approved = isObj(o) && own(o, "approved_by_owner") === true;
    if (d.outcome === "ask" && !approved) return { ok: false, reason: "owner_approval_needed" };
    // No own reservation exists before issue, so an evaluation that left one out skipped counting other runs.
    if (d.excluded_reservation_micro_usd !== 0) return { ok: false, reason: "reservation_excluded" };
    if (!isCount(now)) return { ok: false, reason: "clock_invalid" };
    const b = bindingOf(copy(binding), [], true);
    if (!b || b.task_id !== d.task_id || b.workspace_id !== d.workspace_id) return { ok: false, reason: "binding_invalid" };
    const f = d.facts;
    // The binding names the owner's repository for the room, or none when the room has none; and its base is pinned
    // only later, against the verified checkout.
    const repo = isObj(f.repository) ? f.repository : null;
    if (b.repository_id !== (repo === null ? null : String(repo.provider_repo_id))) return { ok: false, reason: "binding_invalid" };
    if (b.base_commit !== null) return { ok: false, reason: "binding_invalid" };
    return {
      ok: true,
      record: {
        ...b,
        mode: d.outcome === "run" ? "unattended" : "approved",
        prompt_inputs: [...f.prompt_inputs],
        change_request_event_id: f.change_request_event_id,
        facts_key: canonical(f),
        reserved_micro_usd: f.caps.spend_micro_usd,
        issued_at: now,
        expires_at: now + DECISION_TTL_MS,
        consumed: false,
      },
    };
  } catch {
    return { ok: false, reason: "refused" };
  }
}

/**
 * Spends a run decision at the run's start, against a fresh `evaluate` on a fresh `get_task` (with this decision's own
 * reservation passed as `own_reservation_micro_usd`) and the binding as it now stands: every run passes policy, not just
 * the first. Any difference in the run facts, whatever the policy's revision says, or in the task, its version, input
 * hash, repository or base, refuses it; so does an unattended decision whose fresh evaluation no longer says `run`.
 * Returns the record marked consumed, for the caller to store before starting.
 */
export function consumeRunDecision(stored: RunDecisionRecord, fresh: Decision, binding: RunBinding, now: number):
  { ok: true; record: RunDecisionRecord } | { ok: false; reason: ConsumeRefusal } {
  try {
    const record = parseRecord(stored);
    if (!record) return { ok: false, reason: "record_invalid" };
    if (!isCount(now) || now < record.issued_at) return { ok: false, reason: "clock_invalid" };
    if (record.consumed) return { ok: false, reason: "consumed" };
    if (now > record.expires_at) return { ok: false, reason: "expired" };
    if (record.repository_id !== null && record.base_commit === null) return { ok: false, reason: "base_unpinned" };
    const d = copy(fresh);
    if (!isDecision(d)) return { ok: false, reason: "refused" };
    if (record.mode === "unattended" && d.outcome !== "run") return { ok: false, reason: "no_longer_eligible" };
    // The fresh evaluation may leave out this decision's own reservation, as the record holds it, and nothing else.
    const excluded = d.excluded_reservation_micro_usd;
    if (excluded !== 0 && excluded !== record.reserved_micro_usd) return { ok: false, reason: "reservation_mismatch" };
    const b = bindingOf(copy(binding));
    if (!b) return { ok: false, reason: "binding_changed" };
    const same = BINDING_KEYS.every((k) => b[k] === record[k]) && d.task_id === record.task_id && d.workspace_id === record.workspace_id;
    if (!same) return { ok: false, reason: "binding_changed" };
    if (canonical(d.facts) !== record.facts_key) return { ok: false, reason: "facts_changed" };
    return { ok: true, record: { ...record, consumed: true } };
  } catch {
    return { ok: false, reason: "record_invalid" };
  }
}

/**
 * Pins the base of an issued, unspent decision for a room with a repository, exactly once: the commit Runner's fresh
 * checkout was verified at, before the decision is consumed against that same checkout (M7 step 10). A decision with no
 * repository, one pinned to another base, spent or expired, or a base that isn't a commit ID, is refused, so nothing can
 * move a pinned base afterwards. The same base again answers the record as it is, for a restart between pin and consume.
 */
export function pinRunBase(stored: RunDecisionRecord, base_commit: string, now: number): { ok: true; record: RunDecisionRecord } | { ok: false; reason: PinRefusal } {
  try {
    const record = parseRecord(stored);
    if (!record) return { ok: false, reason: "record_invalid" };
    if (!isCount(now) || now < record.issued_at) return { ok: false, reason: "clock_invalid" };
    if (record.consumed) return { ok: false, reason: "consumed" };
    if (now > record.expires_at) return { ok: false, reason: "expired" };
    if (record.repository_id === null) return { ok: false, reason: "no_repository" };
    if (typeof base_commit !== "string" || !COMMIT.test(base_commit)) return { ok: false, reason: "base_invalid" };
    // A restart between the pin and the consume checks out again: the same commit is the pin already made (ruling 6).
    if (record.base_commit === base_commit) return { ok: true, record };
    if (record.base_commit !== null) return { ok: false, reason: "already_pinned" };
    return { ok: true, record: { ...record, base_commit } };
  } catch {
    return { ok: false, reason: "record_invalid" };
  }
}

/**
 * The repository facts a decision was made on, and the task's folder, read back from its canonical facts: what the run's
 * publication must use, and nothing else. Null for a decision with no repository, or a record that doesn't hold valid ones.
 */
export function repositoryOf(stored: RunDecisionRecord): { repository: NonNullable<RunFacts["repository"]>; task_folder: string } | null {
  try {
    const record = parseRecord(stored);
    if (!record || record.repository_id === null) return null;
    const facts = copy(JSON.parse(record.facts_key));
    if (!isObj(facts) || !isObj(facts.repository) || !isRoot(facts.task_folder)) return null;
    const r = facts.repository;
    if (!keysAre(r, ["full_name", "provider_repo_id", "branch"]) || !isFullName(r.full_name) || !isCount(r.provider_repo_id)) return null;
    if (String(r.provider_repo_id) !== record.repository_id || r.branch !== `podster/${record.task_id}`) return null;
    if (facts.task_folder !== `${facts.workspace_root}/${record.workspace_id}/${record.task_id}`) return null;
    return { repository: { full_name: r.full_name, provider_repo_id: r.provider_repo_id, branch: r.branch }, task_folder: facts.task_folder };
  } catch {
    return null;
  }
}

/**
 * The output policy a stored decision was made on (M7 step 11): `share` only when the record is whole and its facts say
 * so, which they do only for a room the owner set to share, every author internal, and the room private or publicly
 * acknowledged (2026-11-27). Anything else, a record that doesn't read included, is `hold`.
 */
export function outputsOf(stored: RunDecisionRecord): "share" | "hold" {
  try {
    const record = parseRecord(stored);
    if (!record) return "hold";
    const facts = copy(JSON.parse(record.facts_key));
    return isObj(facts) && facts.outputs === "share" ? "share" : "hold";
  } catch {
    return "hold";
  }
}

/** Whether a stored decision was made with the room's `ideas` on (issue 952). Anything that doesn't read is off. */
export function ideasOf(stored: RunDecisionRecord): boolean {
  try {
    const record = parseRecord(stored);
    if (!record) return false;
    const facts = copy(JSON.parse(record.facts_key));
    return isObj(facts) && facts.ideas === true;
  } catch {
    return false;
  }
}

/** Whether a stored decision was made with the room's work log on (issue 980): only `work_log: false` is off. Anything that doesn't read is off. */
export function workLogOf(stored: RunDecisionRecord): boolean {
  try {
    const record = parseRecord(stored);
    if (!record) return false;
    const facts = copy(JSON.parse(record.facts_key));
    return isObj(facts) && facts.work_log !== false;
  } catch {
    return false;
  }
}

/**
 * Issue 980 (ruling 104): the room's listed hosts a stored decision was made on, for the work log's observed part; null
 * when the record doesn't read.
 */
export function runShapeOf(stored: RunDecisionRecord): { network: string[] } | null {
  try {
    const record = parseRecord(stored);
    if (!record) return null;
    const facts = copy(JSON.parse(record.facts_key));
    if (!isObj(facts) || !Array.isArray(facts.network) || !facts.network.every((h) => typeof h === "string")) return null;
    return { network: [...(facts.network as string[])] };
  } catch {
    return null;
  }
}

/** The room's visibility a stored decision was made on; anything that doesn't read is `public`, the stricter. */
export function visibilityOf(stored: RunDecisionRecord): "public" | "private" {
  try {
    const record = parseRecord(stored);
    if (!record) return "public";
    const facts = copy(JSON.parse(record.facts_key));
    return isObj(facts) && facts.room_visibility === "private" ? "private" : "public";
  } catch {
    return "public";
  }
}
