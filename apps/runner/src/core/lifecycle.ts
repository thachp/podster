/**
 * Runner's lifecycle (M7 step 8; RUNNER.md lifecycle steps 5 to 10, "Run decisions" and "Recovery and delivery
 * semantics"; decision 29's condition 4 as the owner ruled it on 2026-11-17). For each offer the inbox loop recorded:
 *
 * 1. **A fresh `get_task`, a fresh evaluation.** Every evaluation reads the task again, builds the prompt ONLY from the
 *    inputs its `provenance` lists and the change request ONLY from the exact `event_id` it names (`prompt.ts`), and
 *    hashes the prompt's exact bytes. Every rerun, re-offer and change request is a new event, and so a new evaluation:
 *    no decision is ever reused (RUNNER.md: "Every run passes policy, not just the first").
 * 2. **Serialised policy calls.** Evaluate-then-issue, and evaluate-then-consume, each run as one step behind one gate,
 *    with nothing else evaluating or reserving between them, so the day's reservations the policy is given are right (L5
 *    on #455's review). Issuing never passes `own_reservation_micro_usd`; consuming passes the stored record's own
 *    `reserved_micro_usd`. Each record is stored durably, as returned, before anything acts on it.
 * 3. **Modes.** `run` issues at once. `ask` asks the owner on this machine, outside the gate, then issues with
 *    `approved_by_owner` only if a fresh read and evaluation still match what the owner was shown. `refuse` declines an
 *    offer or releases an accepted task, with the reason code; Runner's own local conditions (stale authority, its own
 *    configuration or clock) leave the task waiting instead, since they say nothing about the task.
 * 4. **`accept_task`** sends the evaluated version and an idempotency key stored before it was first sent. A timeout,
 *    network failure or server error is an unknown outcome: retried with the same key, now or after a restart, before
 *    anything starts. A version conflict means the task changed, and it's evaluated afresh with a new key.
 * 5. **Before any start,** a fresh `get_task` must show the task `accepted` by this agent at the version the accept
 *    answered (a retried accept can answer a stored success after a cancel), then a fresh evaluation and the consume.
 * 6. **During a run,** a check-in at a fixed maximum interval reads the task again and re-evaluates: an authority error
 *    stops the run, then the agent (revocation stops at the next check-in); a cancel, a re-offer, changed inputs or a
 *    changed policy stop the run. Cut off from Podster past the grace period, the run stops too.
 * 7. **A local stop** (the owner's `stop`, or Ctrl-C) ends the run at once: the adapter's stop, with no call to Podster
 *    first, whether Podster is reachable or not. Runner then calls nothing until restarted.
 * 8. **Release only after the old process tree is confirmed stopped.** When it isn't, the entry is held: nothing is
 *    released, no new run starts, and the owner is told, until the adapter confirms it.
 *
 * Step 9 builds the adapter; step 11 submits results.
 *
 * **The repository path (M7 step 10).** In a room whose owner named a repository, the decision is issued with that
 * repository and no base, since `get_repo_access` answers only for an accepted task. Before the consume, under the same
 * gate as the fresh evaluation, `RepositoryPath.prepare` makes a fresh, verified checkout at the commit the run starts
 * from; that commit is pinned into the stored decision (`pinRunBase`) and the consume binds it. A run that succeeds is
 * published only after its container is confirmed stopped: committed, pushed to the task's one branch and opened as a
 * pull request, through Runner's broker. Its title and commit message are a Conventional Commits line from the task's
 * title, as the run's inputs had it, and the type the agent proposed from a fixed list, both held in memory only and made
 * inert on GitHub (`pull-text.ts`). A refusal on the repository path releases the task with its code; a passing
 * failure leaves it to be evaluated afresh.
 *
 * **A held publication (F-2 of M7's security review, S-34).** The commit, the pushed branch and the pull request are
 * outputs under the room's output policy (RUNNER.md lifecycle step 9). Where the room's outputs aren't shared, or GitHub's
 * fresh read before the push shows the repository public (a public destination, which defaults to the owner's review),
 * nothing is committed, pushed or opened until the owner says yes on this machine, for that run only. The question says
 * plainly when the repository reads public, and a yes covers a public push only if it said so. A no publishes nothing and
 * releases the task. With a terminal attached, the question waits for its answer and nothing is published meanwhile;
 * with no terminal to ask on, the publication stays held and, after `REVIEW_HOLD_MS`, the task is released unpublished.
 *
 * **Results (M7 step 11).** A run that ends `succeeded` with a structured result Runner checks again, of status
 * `completed`, is finished and its submission owed; none, or a malformed one, is released, never submitted. A `blocked`
 * result is an answer, not a failure (the architect's ruling of 2026-11-20, below). The result's words are kept in memory only, until they're sent. At a later pass the submission is bound to
 * the run: what it says of the work (the pull request, its commit, the repository) comes from Runner's own records of the
 * run's publication, never from the agent's words; a fresh `get_task` must show the task still accepted by this agent at
 * the version the run started at, with the inputs the run was decided on, or nothing is submitted. The agent's words go
 * only when the run's facts and the room's policy as it stands both allow sharing; otherwise they're held for the owner's
 * review on this machine, Podster gets one fixed progress message, and the owner may share them or not; with no answer
 * within `REVIEW_HOLD_MS`, the result goes without them. Every word is
 * redacted and its hidden characters marked first (`results.ts`). The note is Runner's own. `submit_task` is sent with a
 * key stored first and bound to the note, retried with it on an unknown outcome.
 *
 * **An idea (issue 952, ruling 84).** A completed run's result may carry one idea for the room's Ideas inbox. Runner files
 * it with `submit_idea`, with its own credential, after the submission went through, and only when: the run was decided
 * with the room's `ideas: true` and the policy still says so; the submission's words were shared, by the room's output
 * rule or by the owner's yes on a review that showed the idea; the idea passes the known-secrets rule (`cleanIdea`); and
 * this pairing holds `submit_idea`. Its key is derived from the run, so a retry counts once. Podster decides the rest (the
 * room's switches, the agent's role and allowance); its refusal is logged as a code with IDs and never fails, retries or
 * changes the submission. Nothing in the run's container can file one.
 *
 * **A work log (issue 980, W5; the owner's Q2).** A completed run's result may carry a short work log: four lists of what
 * the agent says. Runner attaches it to the submission with `attach_work_log`, with its own credential, after the
 * submission went through, and only when: the run was decided with the room's work log on (the default) and the policy
 * still says so; the submission's words were shared, by the room's output rule or by the owner's yes on a review that
 * showed the log; the log passes the known-secrets rule (`cleanWorkLog`); and this pairing holds `attach_work_log`.
 * Podster holds it as a draft that only the agent and the person who controls it see, and only that person shares it
 * with reviewers, edits an item or omits it; Runner never shares one. Its key is derived from the run, so a retry attaches
 * once. Podster's refusal is logged as a code with IDs and never fails, retries or changes the submission. The log's
 * text is never stored in Runner's record or logged, and nothing in the run's container can attach one.
 *
 * **A blocked run (the architect's ruling of 2026-11-20).** The agent's reason is reported to the room on the task's thread
 * with `send_message`, as a Runner note built like a submission's (`composeBlockedNote`) and under the same output
 * policy: shared at once where sharing is allowed, otherwise shown to the owner first, with Runner's fixed words only if
 * they decline or the hold runs out. Then, from a fresh read: a run that answered a change request (the task was
 * submitted before) keeps the task with the agent, for a person to answer or reassign; a first run is released, after
 * the report. The run's inputs and facts are recorded (`blocked`), and a later evaluation with the same ones never runs
 * again (`blocked_same_inputs`): a re-offer is declined and an accepted task left as it is. A new change request or
 * edit (new inputs), a change to the owner's policy (new facts), or a message on the task (a person acted) lets it run.
 *
 * **A room's Runner rules (issue 1046; RUNNER-POLICY.md decisions 4 to 9; ruling 89).** Every fresh `get_task` names the
 * room's rules revision. When it's above the revision Runner holds, Runner reads the rules with `get_runner_rules` before it
 * evaluates, and the policy applies the stricter of them and `policy.json` (`effectiveRoom`), which Runner never rewrites.
 * A read that fails leaves the task waiting (`rules_unavailable`), so nothing runs on older rules; rules Runner can't apply,
 * or a pairing that can't read them, make the room unusable here (`runner_rules_unsupported`): an offer is declined and an
 * accepted task released with that code. The inbox's `runner_rules.changed` has Runner read the room's rules at its next
 * pass even with no task. A running run's check-in reads them too, and the run goes on only while its decided facts still
 * fit inside the fresh ones (a narrowing stops it; a widening waits for the next run, ruling 49). Before a publication or a
 * submission shares anything, the rules as they stand then are checked: review required holds it. Runner confirms
 * `applied` only once every running run in the room passed a check-in under the revision, and `not_applied` with its code
 * at once; both are sent with a key stored first. Only the rules' revision, codes and counts are logged.
 *
 * **Site requests (issue 1046; RUNNER-POLICY.md section 12; ruling 101).** Once a run's container is removed and its stop
 * confirmed, the hosts its egress proxy refused as `host_not_listed` may become requests to the agent's controllers, filed
 * with `request_runner_site` before the task is submitted or given up, under `site-requests.ts`' rules and limits: never a
 * host the machine already allows (the room alone forbids it), one left out lately, or past 3 a run and 10 a room a day,
 * and never any text. Each is stored with its key before it's sent. A pairing without the capability files nothing. The
 * owner answers at the terminal (`podster config network`), never Podster: an allow for this task joins the task's hosts
 * (`task_hosts`) from its next run, until the task leaves the machine, and the room's rules still filter it.
 *
 * Agent content is data: a task's words are read only to build and hash the prompt and to show the owner on an ask, and a
 * result's only to show the owner and to submit. Logs carry IDs and codes only.
 */
import type { GateCounts, RunAdapter, RunHandle, RunReport, ScratchCounts, StopResult } from "./adapter.js";
import { GatewayError, meaningOf, roomAccessEnded } from "./errors.js";
import { retryWait } from "./retry.js";
import { acceptedRooms, acknowledgedNetwork, prunedNetworkRecord, type NetworkRecord, isTrustRoomId, parseSightings, sharedPublicRooms, sighted, type SightingRecord } from "./trust.js";
import { consumeRunDecision, effectiveRoom, evaluate, factsFit, factsKey, networkConditions, rulesRevisionOf, type NetworkCondition, type RoomRules, ideasOf, workLogOf, issueRunDecision, outputsOf, visibilityOf, parsePolicyConfig, pinRunBase, policyProblem, repositoryOf, runShapeOf, type AskReason, type Decision, type RunBinding, type RunFacts } from "./policy.js";
import { pullRequestUrl, RepoPathError } from "./repository.js";
import { deliverableOfFactsKey, type DeliverableType } from "./deliverables.js";
import { readTaskDetail, sha256Hex, type TaskDetail } from "./prompt.js";
import { readRoomFacts } from "./setup.js";
import { changedPaths, draftObserved, hostsFrom, type EgressSeen, type ObservedPart } from "./observed.js";
import { cleanIdea, cleanResult, cleanWorkLog, ideaFitsReview, composeBlockedNote, composeNote, machinePaths, type MachineHome, type NotePullRequest, type NoteWords, type ResultView } from "./results.js";
import { parseRunResult, type RunIdea, type RunResult, type RunWorkLog } from "./tool-policy.js";
import type { NudgeBell } from "./nudge.js";
import { AuthorityEnded, waitForNext, type Poller } from "./poller.js";
import { MAX_PROMPT_BYTES } from "./run-interface.js";
import { REFERENCE_CAPABILITIES } from "./references.js";
import { applyAnswer, boundedRules, confirmedAt, emptyRoomRules, forPairing, knownRevision, mayReportRepository, narrowedBy, owedFor, owedForRepository, readRulesAnswer, summaryOf, unusable, type ConfirmedRepository, type RoomRulesRecord } from "./room-rules.js";
import { grantedHosts, isRunId, parseSiteAnswers, planSiteRequests, pruneSiteRequests, SITE_LIMITS, SITE_REQUEST_CAPABILITY, type SiteAnswer, type SiteRequest } from "./site-requests.js";
import { ConfiguredModelReporter } from "./configured-model.js";
import { advertisedOf, AUTO, autoFacts, chooseSpecialist, delegatesOfFactsKey, modeOfFactsKey, specialistFacts, specialistRunsOf, type SpecialistRun } from "./specialists.js";
import type { Offer } from "./state.js";
import type { Clock, Diagnostics, Logger } from "./runtime.js";
import { budgetOf, clockWentBack, dayOf, newEntry, owedReport, owedSubmission, reserve, settle, type After, type BlockedReport, type GiveUp, type Published, type PublishReview, type RunEntry, type RunsState, type RunStore, type Submission } from "./runs.js";

/** The check-in's fixed maximum interval during a run (S-33, S-43). **Proposed** figure. */
export const CHECK_IN_MS = 60_000;
export const MIN_CHECK_IN_MS = 5_000;
/** Tries of one command within a tick before it waits for the next, always with the same key. */
const COMMAND_TRIES = 4;
const FIRST_BACKOFF_MS = 2_000;
/** The longest wait between a command's tries, a 429's Retry-After included. */
const LONGEST_COMMAND_WAIT_MS = 60_000;
/** Evaluations of one task in one UTC day, past which it waits for the next (S-09: re-offers are rate-limited). */
export const MAX_ATTEMPTS_PER_DAY = 20;
/** How long an ask the owner put off waits before it's asked again. */
export const ASK_AGAIN_MS = 10 * 60 * 1000;
/** How long a task waits on a local condition before it's evaluated again; also the wait between publication tries. */
export const WAIT_MS = 60_000;
/**
 * How long a finished run's publication is retried after its first passing failure before the task is released as
 * `repo_publish_failed` (the ruling on #462's held publications). **Proposed** figure.
 */
export const PUBLISH_RETRY_MS = 60 * 60 * 1000;
/** A finished run whose stop is confirmed and whose publication is held for a retry: it runs nothing. */
const publicationHeld = (e: RunEntry) => e.phase === "held" && e.after_stop?.kind === "finish" && (typeof e.publish_since === "number" || (!!e.publish_review && e.publish_review.run_ref === (e.run_ref ?? "")));

/**
 * The one progress message Podster gets while a result waits for the owner's review: Runner's fixed status, with no word
 * of the agent's (RUNNER.md: "fixed status generated by Runner, with no model text").
 */
export const HELD_STATUS = "Podster Runner finished its run for this task. The result waits for review by the owner of the machine it ran on before any of it is shared.";
/**
 * How long a result's words wait for the owner's review before the result is submitted without them, with Runner's fixed
 * note only: the ruling on #465's review, for a held review with no terminal to answer it. **Proposed** figure.
 */
export const REVIEW_HOLD_MS = 24 * 60 * 60 * 1000;
/** Refusals of a submission that are safe to send again as they were. */
const SUBMIT_AGAIN = new Set(["pull_request_unread"]);

/** Refusals about Runner's own state, not the task: they leave the task waiting rather than give it up. */
const LOCAL = new Set(["authority_stale", "config_invalid", "budget_invalid", "clock_invalid", "rules_unavailable"]);
/**
 * Refusals that come from the owner's own budget or configuration. Podster is told only `runner_unavailable`, so a
 * decline doesn't disclose the owner's caps or allowlists; the reason itself stays in Runner's record and log (Info on
 * #458's review).
 */
const PRIVATE = new Set([
  "day_budget_exhausted",
  "room_not_configured",
  "requester_out_of_scope",
  "author_out_of_scope",
  // The owner's repository scope and Runner's own setup (M7 step 10): Podster hears only that Runner can't do it.
  "repository_unavailable",
  "repo_repository_out_of_scope",
  "repo_clone_url_unexpected",
  "repo_repository_id_mismatch",
  "repo_repository_renamed",
  "repo_path_unsafe",
  "repo_helper_unavailable",
  "repository_not_in_policy",
  // F-2: the owner's own answer on this machine about a held push, or its absence.
  "publish_declined",
  "publish_review_expired",
]);
export const GENERIC_REASON = "runner_unavailable";
/** A task's specialist this Runner can't run, or that the room no longer grants: the task goes back, never run plainly. */
const SPECIALIST_REFUSALS = new Set(["specialist_unavailable", "specialist_revoked"]);
/** Events that count as a new attempt at a task: an offer or re-offer, and a change request (L6 on #458). */
const TRIGGERS = new Set(["task.offered", "task.changes_requested", "offered"]);
/**
 * Events read afresh without counting as an attempt, so no task is left unconsidered (L6 liveness, re-review of #458):
 * reconciliation finding a task accepted by this agent, and an edit to a task that's still offered.
 */
const RECHECKS = new Set(["accepted", "task.updated"]);

export type AskView = {
  workspace_id: string;
  task_id: string;
  reason: AskReason;
  room_visibility: RunFacts["room_visibility"];
  /**
   * The room is public, its outputs are "share" in the owner's policy, and Runner holds them only for want of the
   * public-sharing acknowledgement, so the screen says how to accept it (2026-11-27).
   */
  public_share_held?: boolean;
  /**
   * F-5, for `shell_network_not_acknowledged` only: whether the room's policy lists hosts, whether a current
   * acknowledgement already covers them, and whether this run would also reach a host allowed for this task only, so the
   * screen prints the command only where it would help; and (F-18) which conditions made the run need it, as fixed codes.
   */
  shell_network?: { listed: boolean; listed_covered: boolean; task_hosts: boolean; because: NetworkCondition[] };
  requester: string;
  authors: RunFacts["authors"];
  tools: RunFacts["tools"];
  /** The specialist the run would be, by catalog ID, or `auto` (issue 749, slices 4 and 6); absent for a plain run. */
  specialist?: string;
  /** Under Auto: the specialists the lead may delegate to, by catalog ID. */
  delegates?: string[];
  /** The task's deliverable codes (issue 977), checked against the fixed list; absent for a task without one. */
  deliverable_types?: DeliverableType[];
  /** Issue 1029: present, and true, only where the run would have the read-only reference tools. */
  references?: true;
  /**
   * Issue 1046: the room's Runner rules revision the run was evaluated under, and what they took away here, as fixed
   * words and counts (never a host's name); absent for a room without rules.
   */
  room_rules?: { revision: number; narrowed: string[] };
  network: string[];
  caps: RunFacts["caps"];
  /** The owner's repository for the room, which the run is checked out from and published to (step 10). */
  repository: RunFacts["repository"];
  /** The task's words, untrusted, for the owner to read. Never stored or logged. */
  inputs: { input: string; text: string }[];
};
export type OwnerAnswer = "approve" | "decline" | "later";
/** Asks the owner on this machine. Silence is never approval: no answer is `later`. A local stop abandons the question. */
export interface OwnerPrompter {
  ask(view: AskView, signal?: AbortSignal): Promise<OwnerAnswer>;
  /**
   * Step 11: whether a held result's words may be shared. `approve` shares them, `decline` submits without them, and
   * `later` (or no way to ask) keeps them held. Silence is never approval.
   */
  review?(view: ResultView, signal?: AbortSignal): Promise<OwnerAnswer>;
  /**
   * F-2 (S-34): whether a held publication may go: Runner's commit, the push of the task branch and its pull request.
   * `approve` publishes this run's work, `decline` publishes nothing and releases the task, and `later` (or no way to ask)
   * keeps it held. Silence is never approval.
   */
  publication?(view: PublicationView, signal?: AbortSignal): Promise<OwnerAnswer>;
}

/**
 * What the owner sees for a held publication: Runner's own facts only, no word of the agent's or the task's. `reason` is
 * `outputs_held` when the room's outputs aren't shared, and `repository_public` when GitHub reads the repository as public.
 */
export type PublicationView = {
  workspace_id: string;
  task_id: string;
  reason: "outputs_held" | "repository_public";
  full_name: string;
  branch: string;
  task_folder: string;
  /** GitHub's read just before the question: true public, false private, null when Runner couldn't read it. */
  repository_public: boolean | null;
};

export type PolicyCalls = { evaluate: typeof evaluate; issueRunDecision: typeof issueRunDecision; consumeRunDecision: typeof consumeRunDecision; pinRunBase?: typeof pinRunBase };

/** A task's repository work, as the lifecycle hands it over: the repository and branch are the decision's own facts. */
export type RepoTask = { workspace_id: string; task_id: string; task_folder: string; repository: NonNullable<RunFacts["repository"]> };
/**
 * What a publication's words are made from (`pull-text.ts`): the task's title as the run's inputs had it, untrusted, and
 * the type the agent proposed. Both are held in memory only, so after a restart they are null and the title falls back.
 */
export type PublishWords = { title: string | null; change_type: string | null };
/** `changed_paths`: the paths git reported changed from the pinned commit (issue 980, ruling 104), for the observed part. */
export type Publication = { kind: "published"; branch: string; commit: string; pr_number: number; changed_paths?: string[] } | { kind: "no_changes" };

/**
 * The repository path (M7 step 10; `src/node/repo-path.ts`). It holds the task's token in memory, outside every
 * container, and throws `RepoPathError` with a fixed code for anything it refuses or can't do.
 */
export interface RepositoryPath {
  /**
   * A fresh checkout in the task's folder, its Git folder outside it, at the commit the run starts from: the default
   * branch's head, or `continue_from` (what Runner last pushed) while the task branch on GitHub still points at it.
   * Answers that commit, verified as the checkout's head with nothing changed.
   */
  prepare(task: RepoTask & { continue_from: string | null }, signal: AbortSignal): Promise<{ repository_id: string; base_commit: string; public?: boolean }>;
  /** After the run's container is confirmed stopped: commit on top of `base_commit`, push the task branch, open its pull request. */
  publish(task: RepoTask & { base_commit: string; reviewed?: boolean } & Partial<PublishWords>, signal: AbortSignal): Promise<Publication>;
  /**
   * F-2: whether GitHub reads the repository as public now, from the same checked read a publication makes. Optional:
   * without it, a held-outputs question says the visibility is unknown, and the push still refuses a public repository
   * the owner wasn't told about.
   */
  isPublic?(task: RepoTask, signal: AbortSignal): Promise<boolean>;
  /** Drops what it holds for the task, its token included. */
  forget(workspace_id: string, task_id: string): void;
  /**
   * Before a run of a task Podster says isn't linked: the task's folder, exactly `workspace_root/workspace/task`, and its
   * Git folder are removed without following any link, so the run starts in an empty folder.
   */
  clear(task: { workspace_id: string; task_id: string; task_folder: string; workspace_root: string }): Promise<void>;
}

export type LifecyclePoller = Pick<Poller, "agentId" | "authorityFresh" | "request" | "granted" | "endAuthority" | "record" | "graceMs"> & Partial<Pick<Poller, "updateRecord">>;

export type LifecycleDeps = {
  poller: LifecyclePoller;
  runs: RunStore;
  /**
   * The owner's run policy: a function that reads Runner's local file afresh, called on every evaluation, so a change
   * such as switching a room's unattended runs off counts at the next one with no restart (L7 on #458). A plain value is
   * used as it is, for tests. A read that throws reads as no policy, which refuses.
   */
  config: unknown | (() => unknown | Promise<unknown>);
  /**
   * The owner's trust-statement acceptances (F-3): Runner's own `trust.json`, read afresh on every evaluation like the
   * policy. Missing, or a read that throws, is none, so every unattended room asks.
   */
  trust?: unknown | (() => unknown | Promise<unknown>);
  /**
   * The owner's public-sharing acknowledgements (the owner's ruling of 2026-11-27): Runner's own `public-share.json`,
   * read afresh on every evaluation. Missing, or a read that throws, is none, so every public room's words are held.
   */
  publicShare?: unknown | (() => unknown | Promise<unknown>);
  /**
   * The owner's shell-and-network acknowledgements (F-5 of the M7 security review): Runner's own `shell-network.json`,
   * read afresh on every evaluation. Missing, or a read that throws, is none, so an unattended room with shell, a listed
   * host and a repository not read as public asks.
   */
  networkAck?: unknown | (() => unknown | Promise<unknown>);
  /**
   * F-5: writes `shell-network.json` back without the acknowledgements the policy no longer matches (a room without
   * `shell`, with other hosts, or gone), so putting them back asks again. Without it, they're left out in memory only.
   */
  networkAckWrite?: (record: NetworkRecord) => Promise<void>;
  /**
   * What Runner last saw of each room's visibility (`room-visibility.json`), which binds a public-sharing acknowledgement
   * to the room's current public stretch. Read and written on each evaluation that sees a room; without it, or when a
   * write fails, no public room's words are shared.
   */
  sightings?: { read(): Promise<unknown>; write(record: SightingRecord): Promise<void> };
  adapter: RunAdapter;
  /**
   * Runner's home: a policy whose workspace root overlaps it is refused (ruling 4 on #462). `run` always gives it; tests
   * may leave it out.
   */
  home?: string;
  /**
   * The machine's own home folder (`os.homedir()`, `process.platform`), written as `~` wherever the agent's words name it
   * before they're shown or sent (review L2 on PR 1077). `run` always gives it; left out, only the generic rules apply.
   */
  machineHome?: MachineHome;
  /** The repository path; without it, a room with a repository refuses its tasks (`repository_unavailable`). */
  repository?: RepositoryPath;
  prompter: OwnerPrompter;
  clock: Clock;
  log: Logger;
  /** The local diagnostics file: each failure's code and raw error, redacted and bounded there, never sent anywhere. */
  diagnostics?: Diagnostics;
  /** For tests, to watch the calls. The policy itself by default. */
  policy?: PolicyCalls;
  /** Idempotency keys and run IDs. */
  newId?: () => string;
  checkInMs?: number;
  /** Role invites (issue 522, `roles.ts`), seen to at the start of each pass without waiting for the owner (issue 528). Left out, invites are only recorded. */
  roles?: { pass(signal: AbortSignal): Promise<void> };
  /** Room changes after setup (issue 523, `room-facts.ts`), seen to after role invites, without waiting for the owner. */
  rooms?: { pass(signal: AbortSignal): Promise<void> };
  /**
   * The specialists the owner advertises on this machine (`specialists.json`, slice 2), read afresh on every evaluation,
   * as a list of catalog IDs. Missing, unreadable or a read that throws is none, so every task that runs as a specialist
   * is refused with `specialist_unavailable`, and plain tasks run as before.
   */
  specialists?: unknown | (() => unknown | Promise<unknown>);
  /**
   * Issue 1046: the hosts a run's egress proxy refused as `host_not_listed`, handed over once after its container was
   * removed (the sandbox's `refusedHosts`). Left out, Runner files no site requests.
   */
  refusedHosts?: (run_ref: string) => string[];
  /**
   * Issue 980 (ruling 104): what the run's egress proxy decided, by host, handed over once after its container was removed
   * (the sandbox's `egressSeen`), for the work log's observed part. Left out, or null, a run with listed hosts sends no
   * observed part, since Runner can't say what it reached.
   */
  egressSeen?: (run_ref: string) => EgressSeen | null;
  /**
   * Issue 1046: the owner's answers to site requests (`site-answers.json`, written only by `config network`), read afresh
   * on every evaluation. Missing, unreadable or malformed is none: no host allowed for any task.
   */
  siteAnswers?: unknown | (() => unknown | Promise<unknown>);
};

export type TickOutcome = "idle" | "revoked" | "stopped";


/** One at a time: each call waits for the one before it. */
class Gate {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T> | T): Promise<T> {
    const result = this.tail.then(fn);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

const keyOf = (workspace: string, task: string) => `${workspace}/${task}`;
/** Passes on which a lost submit answer is asked for again while Podster can't be reached, before the log is left. */
const REPLAY_PASSES = 3;
/** A submission number from Podster's answer: a whole number from 1, or none. */
const submissionNumber = (v: unknown): number | undefined => (typeof v === "number" && Number.isSafeInteger(v) && v >= 1 ? v : undefined);
/** What marks an offer as new: its latest event, sequence, status and version, never the time it was last listed. */
export const markerOf = (offer: Offer) => `${offer.last}|${offer.seq ?? "-"}|${offer.version ?? "-"}`;
const ACTIVE = new Set(["accepting", "ready", "running", "giving_up", "held", "reporting"]);
/** The SHA-256 of a decision's facts, as a blocked run's record keeps it. */
const factsHash = (key: string) => sha256Hex(new TextEncoder().encode(key));

/** Resolves with `promise`, or with `aborted` at once when the signal fires, whichever is first. */
function orAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | typeof ABORTED> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.resolve(ABORTED);
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      promise.catch(() => undefined);
      resolve(ABORTED);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}
const ABORTED = Symbol("aborted");

/** A report's scratch counts, only as two whole numbers; anything else is none. */
function scratchOf(v: unknown): ScratchCounts | null {
  if (typeof v !== "object" || v === null) return null;
  const { home_files, tmp_files } = v as Record<string, unknown>;
  const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  return count(home_files) && count(tmp_files) ? { home_files, tmp_files } : null;
}

export class Lifecycle {
  private readonly deps: LifecycleDeps;
  private readonly policy: PolicyCalls;
  private readonly gate = new Gate();
  private readonly newId: () => string;
  readonly checkInMs: number;
  private state: RunsState;
  /** What the owner approved on an ask, by task, until it's issued: it holds only while a fresh read still matches. */
  /** Public rooms set to share whose words the last evaluation held for want of the public-sharing acknowledgement. */
  private readonly shareHeld = new Set<string>();
  /**
   * F-5: what Runner's own latest GitHub read said of each repository, by its numeric ID: true public, false private. In
   * memory only, so after a restart every repository counts as private again until a checkout reads it.
   */
  private readonly repoPublic = new Map<number, boolean>();
  /** F-5: what the ask screen says for a task's latest `shell_network_not_acknowledged`, by task. */
  private readonly networkViews = new Map<string, { listed: boolean; listed_covered: boolean; task_hosts: boolean; because: NetworkCondition[] }>();
  private readonly approvals = new Map<string, { hash: string; version: number; facts: string }>();
  /** Each finished run's structured result, by task, until it's submitted: in memory only, never stored or logged. */
  private readonly results = new Map<string, { run_ref: string; result: RunResult }>();
  /** A succeeded run's counts of files left in HOME and /tmp, for the publish's `no_changes` line; in memory only. */
  private readonly scratch = new Map<string, { run_ref: string; counts: ScratchCounts }>();
  /** Each repository run's task title, as its inputs had it, by task, for its pull request: in memory only, never stored or logged. */
  private readonly titles = new Map<string, { run_ref: string; title: string }>();
  /**
   * Issue 952: the runs whose idea the owner was shown on a held review, so a yes covers it, by run; `dropped:` and the run
   * for one too long to review, which is never sent. Memory only, as the words.
   */
  private readonly ideasShown = new Map<string, string>();
  /** Issue 980: the runs whose work log the owner was shown on a held review, so a yes covers it, by run. Memory only. */
  private readonly workLogsShown = new Map<string, string>();
  /**
   * Each run's last `submit_task` request, by task, so a lost answer can be asked for again under its key (review L1 on PR
   * 1077): the submission number the work log goes to is then Podster's answer to this run's own send, never a later
   * read's. It carries the note, so it's memory only and forgotten with the words.
   */
  private readonly submitsSent = new Map<string, { run_ref: string; args: Record<string, unknown> }>();
  /** Passes on which asking again for a lost submit answer couldn't reach Podster, by task: bounded by `REPLAY_PASSES`. */
  private readonly replayPasses = new Map<string, number>();
  /** The machine-path rules for the agent's words, from the machine's home folder. */
  private readonly paths: (text: string) => string;
  /** Issue 1029: rooms already told `pair_again_for_references`, so it's logged once until the room or pairing changes. */
  private readonly pairAgainForReferences = new Set<string>();
  /** Issue 1046: rooms already told `pair_again_for_room_rules`, so it's logged once. */
  private readonly pairAgainForRules = new Set<string>();
  /**
   * Issue 1046 (1244 low): the revision each room's applied confirmation stayed owed at because `policy.json` couldn't be
   * read or isn't this pairing's organization's, so it's logged once per room and revision rather than every pass; dropped
   * once the policy reads again. Memory only.
   */
  private readonly policyUnreadableFor = new Map<string, number>();
  /** Issue 1046: the highest rules revision each running run passed a check-in under, by task. Memory only. */
  private readonly checkedUnder = new Map<string, number>();
  /**
   * Issue 1046: the rules revision the latest `get_task` of each room named; null when it named one Runner can't read,
   * which counts as a newer revision it can't get. Memory only: every evaluation reads the task afresh anyway.
   */
  private readonly latestRevision = new Map<string, number | null>();
  /** Issue 1046: what the room's rules took away in the last evaluation of each task, for its ask screen. Memory only. */
  private readonly narrowed = new Map<string, { revision: number; narrowed: string[] }>();
  /** The agent's own organization, checked at open: a policy reread later must still name it. */
  private ownerOrg = "";

  private constructor(deps: LifecycleDeps, state: RunsState) {
    this.deps = deps;
    this.state = state;
    this.policy = { evaluate, issueRunDecision, consumeRunDecision, pinRunBase, ...deps.policy };
    this.newId = deps.newId ?? (() => crypto.randomUUID());
    this.checkInMs = Math.min(Math.max(Math.round(deps.checkInMs ?? CHECK_IN_MS), MIN_CHECK_IN_MS), CHECK_IN_MS);
    this.paths = machinePaths(deps.machineHome);
  }

  /**
   * The lifecycle for a connected Runner. Refuses a run policy it can't read, or one whose `owner_org` isn't the agent's
   * own organization, which would make every author of that organization read as the owner's. A run that was going when
   * Runner last stopped is held until the adapter confirms it stopped, then released: a run is never resumed.
   */
  static async open(deps: LifecycleDeps): Promise<Lifecycle> {
    const parsed = parsePolicyConfig(await readConfig(deps.config), homeOf(deps));
    if (!parsed.ok) throw new Error(`Runner's run policy can't be used: ${policyProblem(parsed.at)}. Nothing was started.`);
    const identity = (await deps.poller.request("get_identity")) as Record<string, unknown> | null;
    if (identity?.id !== deps.poller.agentId) throw new AuthorityEnded();
    if (identity?.org_id !== parsed.value.owner_org) throw new Error("The run policy's owner_org isn't this agent's organization. Nothing was started.");
    const lifecycle = new Lifecycle(deps, await deps.runs.load());
    lifecycle.ownerOrg = parsed.value.owner_org;
    await lifecycle.recover();
    return lifecycle;
  }

  /** A copy of the record as it stands. */
  get record(): RunsState {
    return structuredClone(this.state);
  }

  private now() {
    return this.deps.clock.now();
  }

  private async save(next: RunsState) {
    await this.deps.runs.save(next);
    this.state = next;
  }

  /** Saves the record with this entry, and the ledger, as given. */
  private async put(entry: RunEntry, ledger = this.state.ledger, nextReservation = this.state.next_reservation) {
    const key = keyOf(entry.workspace_id, entry.task_id);
    const entries = { ...this.state.entries, [key]: { ...entry, updated_at: this.now() } };
    await this.save({ ...this.state, ledger, next_reservation: nextReservation, entries, ...this.sitesAfter(entry, entries) });
  }

  /**
   * Issue 1046: the site requests kept once this entry is saved. A task that left the machine (its work here ended with
   * the task kept as it is, never a fresh evaluation, or its submission went) drops its requests, and every allow for it
   * with them; so does a task Runner no longer records, or a request older than 30 days.
   */
  private sitesAfter(entry: RunEntry, entries: Record<string, RunEntry>): Pick<RunsState, "site_requests"> {
    const sites = this.state.site_requests;
    if (sites === undefined) return {};
    const left = (entry.phase === "done" && entry.marker !== "") || entry.submission?.state === "submitted";
    const kept = sites.filter((r) => r.state === "declined" || !(left && r.workspace_id === entry.workspace_id && r.task_id === entry.task_id));
    return { site_requests: pruneSiteRequests(kept, (ws, task) => Object.hasOwn(entries, keyOf(ws, task)), this.now()) };
  }

  private log(at: string, outcome: string, entry: { workspace_id: string; task_id: string }, extra: { code?: string; status?: number; count?: number; stage?: string; home_files?: number; tmp_files?: number } = {}) {
    this.deps.log(at, outcome, { agent: this.deps.poller.agentId, workspace: entry.workspace_id, task: entry.task_id, ...extra });
  }

  /** A failure, for the local diagnostics file only: its code, the task's IDs and the raw error, if there is one. */
  private diagnose(at: string, entry: { workspace_id: string; task_id: string; run_ref?: string | null }, code: string, error?: unknown) {
    this.deps.diagnostics?.record({ at, code, workspace: entry.workspace_id, task: entry.task_id, ...(entry.run_ref ? { run_ref: entry.run_ref } : {}), ...(error === undefined ? {} : { error }) });
  }

  /**
   * Ends every attempt that has no process: its reservation settles at zero, and nothing more is sent for it. A run that
   * may still be going stays held.
   */
  private async abandon(outcome: string) {
    let ledger = this.state.ledger;
    const entries = { ...this.state.entries };
    for (const [key, entry] of Object.entries(entries)) {
      if (entry.phase !== "accepting" && entry.phase !== "ready" && entry.phase !== "giving_up" && entry.phase !== "waiting") continue;
      ledger = settle(ledger, entry.reservation, 0, this.now());
      entries[key] = { ...entry, phase: "done", outcome, decision: null, reservation: null, accept_key: null, give_up: null, expected_version: null, retry_at: null, updated_at: this.now() };
    }
    await this.save({ ...this.state, ledger, entries });
  }

  private async recover() {
    const agent = this.deps.poller.agentId;
    if (this.state.agent_id !== agent) {
      // A record left by an earlier pairing on this home: its tasks aren't this agent's. Spend so far still counts.
      if (this.state.agent_id !== null) await this.abandon("other_agent");
      // Issue 1046: the rooms' rules stay, but what the earlier pairing confirmed or owed was its own.
      await this.save({ ...this.state, agent_id: agent, ...(this.state.room_rules ? { room_rules: forPairing(this.state.room_rules) } : {}) });
    }
    // Issue 1046: a revision held but neither confirmed nor owed (a record after `forget`, or one another agent left) is
    // owed now, as this agent, so its status doesn't stay Pending for a revision it applies.
    const rooms = this.state.room_rules ?? {};
    const owing = Object.values(rooms).map((r) => ({ r, owed: owedFor(r, this.newId) })).filter((x) => x.owed !== null);
    if (owing.length > 0) await this.save({ ...this.state, room_rules: { ...rooms, ...Object.fromEntries(owing.map(({ r, owed }) => [r.workspace_id, { ...r, owed }])) } });
    for (const entry of Object.values(this.state.entries)) {
      if (entry.phase !== "running") continue;
      // Runner stopped mid-run: whatever the run spent is unknown, so the whole reservation counts.
      const ledger = settle(this.state.ledger, entry.reservation, null, this.now());
      await this.put({ ...entry, phase: "held", outcome: "runner_restarted", reservation: null, after_stop: { kind: "release", reason: "runner_restarted" } }, ledger);
      this.log("lifecycle.run", "held", entry, { code: "runner_restarted" });
    }
  }

  /**
   * One pass: held runs, owed commands, a ready run, then new events, one task at a time. A run started here is supervised
   * to its end before this returns. `signal` is the local stop.
   */
  async tick(signal: AbortSignal): Promise<TickOutcome> {
    if (signal.aborted) return "stopped";
    // One pass at a time: a second call while one runs does nothing.
    if (this.busy) return "idle";
    this.busy = true;
    this.tickSignal = signal;
    try {
      await this.deps.roles?.pass(signal);
      await this.deps.rooms?.pass(signal);
      await this.rulesPass(signal);
      // Never awaited here: a slow or hung gateway on the report never delays task work (review low of PR 1284).
      this.startConfiguredModelReport();
      return await this.work(signal);
    } catch (error) {
      if (error instanceof AuthorityEnded) {
        await this.abandon("revoked");
        await this.deps.poller.endAuthority();
        return "revoked";
      }
      if (signal.aborted) return "stopped";
      const failure = error instanceof GatewayError ? error : new GatewayError(0, "unknown");
      this.deps.log("lifecycle.tick", "unreachable", { agent: this.deps.poller.agentId, status: failure.status, code: failure.code });
      this.deps.diagnostics?.record({ at: "lifecycle.tick", code: failure.code, error });
      return "idle";
    } finally {
      this.busy = false;
    }
  }
  private busy = false;
  /** Ruling 118: the configured-model report, kept for this process, so each adapter is reported once. */
  private configuredModel: ConfiguredModelReporter | undefined;
  /** The report under way, if any: at most one at a time, whatever the passes do meanwhile. */
  private configuredModelInFlight: Promise<void> | null = null;

  /** Starts the configured-model report unless one is already under way. It runs beside task work and never holds it. */
  private startConfiguredModelReport(): void {
    if (this.configuredModelInFlight !== null) return;
    this.configuredModelInFlight = this.configuredModelPass().finally(() => {
      this.configuredModelInFlight = null;
    });
  }

  /** The configured-model report under way, settled when it ends (at once if none is), for tests. It never rejects. */
  configuredModelReport(): Promise<void> {
    return this.configuredModelInFlight ?? Promise.resolve();
  }

  /**
   * Ruling 118 (CONFIGURED-MODEL.md, slice C5): tells Podster the adapter `policy.json` names now, with its profile's
   * model, at the first pass and whenever the adapter changes (`configured-model.ts`). Quiet: whatever Podster answers, and
   * whatever goes wrong, nothing here holds a task or ends the pass.
   */
  private async configuredModelPass(): Promise<void> {
    try {
      this.configuredModel ??= new ConfiguredModelReporter({ poller: this.deps.poller, clock: this.deps.clock, log: this.deps.log });
      const parsed = parsePolicyConfig(await readConfig(this.deps.config), homeOf(this.deps));
      await this.configuredModel.pass(parsed.ok ? parsed.value.adapter : null);
    } catch {
      // Never in a run's way.
    }
  }
  /** The local stop of the pass under way, so a publication after a confirmed stop never runs past it. */
  private tickSignal: AbortSignal | undefined;

  private entries(phase: RunEntry["phase"]) {
    return Object.values(this.state.entries).filter((e) => e.phase === phase);
  }

  /**
   * F-5: the current shell-and-network acknowledgements, as the run policy takes them, after leaving out any the policy's
   * rooms no longer match (`prunedNetworkRecord`) and writing that back, so a removed shell or a changed host list stays
   * lapsed when put back. Without readable rooms, the record is read as it is.
   */
  private async networkAcks(rooms: readonly RoomPolicyLike[] | null): Promise<ReturnType<typeof acknowledgedNetwork>> {
    const raw = this.deps.networkAck === undefined ? null : await readConfig(this.deps.networkAck);
    if (rooms === null) return acknowledgedNetwork(raw, this.now());
    const pruned = prunedNetworkRecord(raw, rooms);
    if (pruned === null) return [];
    if (pruned.changed) {
      const lapsed = (raw as { rooms: unknown[] }).rooms.length - pruned.record.rooms.length;
      try {
        await this.deps.networkAckWrite?.(pruned.record);
        this.deps.log("lifecycle.network_ack", "lapsed", { agent: this.deps.poller.agentId, count: lapsed });
      } catch {
        this.deps.log("lifecycle.network_ack", "write_failed", { agent: this.deps.poller.agentId, count: lapsed });
      }
    }
    return acknowledgedNetwork(pruned.record, this.now());
  }

  private async work(signal: AbortSignal): Promise<TickOutcome> {
    // F-5: a shell or host change the policy shows now lapses a room's acknowledgement, even between tasks.
    if (this.deps.networkAck !== undefined) {
      const parsed = parsePolicyConfig(await readConfig(this.deps.config), homeOf(this.deps));
      if (parsed.ok) await this.networkAcks(parsed.value.rooms);
    }
    // No run is supervised between passes, so any entry still recorded as running is an orphan: held (M2 on #458).
    for (const entry of this.entries("running")) await this.holdOrphan(entry, "run_interrupted");
    for (const entry of this.entries("held")) {
      if (publicationHeld(entry)) {
        // Its stop was confirmed before the publication was first tried: tried again once its wait is over.
        if (signal.aborted) return "stopped";
        if (entry.retry_at === null || this.now() >= entry.retry_at) await this.afterStop(entry, { kind: "finish" });
        continue;
      }
      const stopped = entry.run_ref !== null && (await this.deps.adapter.confirmStopped(entry.run_ref, delegationsOf(entry)).catch(() => false));
      if (!stopped) continue;
      this.log("lifecycle.run", "confirmed_stopped", entry);
      await this.afterStop(entry, entry.after_stop ?? { kind: "none" });
    }
    const unconfirmed = this.entries("held").filter((e) => !publicationHeld(e));
    if (unconfirmed.length > 0) {
      // A run that may still be going: nothing is released and nothing new starts until it's confirmed stopped.
      this.deps.log("lifecycle.held", "waiting_for_owner", { agent: this.deps.poller.agentId, count: unconfirmed.length });
      return "idle";
    }
    for (const entry of this.entries("finished")) {
      // Step 11: an owed submission, once any wait for the owner's review is over.
      if (signal.aborted) return "stopped";
      if (entry.submission?.state === "owed" && (entry.retry_at === null || this.now() >= entry.retry_at)) await this.submit(entry, signal);
    }
    for (const entry of this.entries("reporting")) {
      // A blocked run's reason, owed to the room, once any wait for the owner's review is over.
      if (signal.aborted) return "stopped";
      if (entry.retry_at === null || this.now() >= entry.retry_at) await this.report(entry, signal);
    }
    for (const entry of this.entries("giving_up")) {
      if (signal.aborted) return "stopped";
      await this.sendGiveUp(entry, signal);
    }
    for (const entry of this.entries("accepting")) {
      if (signal.aborted) return "stopped";
      await this.accept(entry, signal);
    }
    // The owner's limit on tasks held at once counts every held publication, and the run that would start now.
    const waiting = Object.values(this.state.entries).filter(publicationHeld).length;
    if (waiting > 0 && waiting + 1 > (await this.maxActive())) {
      this.deps.log("lifecycle.held", "publication_waiting", { agent: this.deps.poller.agentId, count: waiting });
      return "idle";
    }
    for (const entry of this.entries("ready")) {
      if (signal.aborted) return "stopped";
      return this.start(entry, signal);
    }
    const offers = Object.values(this.deps.poller.record.offers).sort((a, b) => a.updated_at - b.updated_at);
    for (const offer of offers) {
      if (signal.aborted) return "stopped";
      const key = keyOf(offer.workspace_id, offer.task_id);
      const entry = this.state.entries[key];
      if (entry && ACTIVE.has(entry.phase)) continue;
      const marker = markerOf(offer);
      // Only an offer, a re-offer or a change request is a new attempt; a retry after a refused consume or give-up
      // (marker cleared) and a wait that's over aren't, and any other event only moves the marker (L6 on #458).
      const waitOver = !!entry && entry.phase === "waiting" && entry.retry_at !== null && this.now() >= entry.retry_at;
      let counted = false;
      let onlyIfOffered = false;
      if (!entry) counted = true;
      else if (entry.marker === "") counted = false;
      else if (entry.marker !== marker && TRIGGERS.has(offer.last)) counted = true;
      else if (entry.marker !== marker && offer.last === "task.message" && entry.blocked) {
        // A message on a task whose last run answered blocked: a person acted, so the same inputs may run again.
        await this.put({ ...entry, blocked: null });
        counted = true;
      }
      else if (entry.marker !== marker && RECHECKS.has(offer.last)) onlyIfOffered = offer.last === "task.updated";
      else {
        if (entry.marker !== marker) await this.put({ ...entry, marker });
        if (!waitOver) continue;
      }
      await this.consider(offer, marker, counted, signal, false, onlyIfOffered);
      if (signal.aborted) return "stopped";
      const now = this.state.entries[key];
      if (now?.phase === "giving_up") await this.sendGiveUp(now, signal);
      const after = this.state.entries[key];
      if (after?.phase === "accepting") await this.accept(after, signal);
      if (signal.aborted) return "stopped";
      const ready = this.state.entries[key];
      if (ready?.phase === "ready") return this.start(ready, signal);
    }
    return "idle";
  }

  /** The owner's `max_active_tasks`, read afresh; one when the policy can't be read. */
  private async maxActive(): Promise<number> {
    const parsed = parsePolicyConfig(await readConfig(this.deps.config), homeOf(this.deps));
    return parsed.ok ? parsed.value.max_active_tasks : 1;
  }

  /** A fresh `get_task`. Null when the gateway refuses the read (the task isn't this agent's to read) or it's malformed. */
  private async read(workspace: string, task: string): Promise<TaskDetail | null> {
    let answer: unknown;
    try {
      answer = await this.deps.poller.request("get_task", { workspace_id: workspace, task_id: task });
    } catch (error) {
      if (error instanceof GatewayError && meaningOf(error) === "refused") return null;
      throw error;
    }
    const detail = await readTaskDetail(answer);
    // An answer about another task is never read as this one (step 12's harness).
    if (!detail || detail.task.id !== task) return null;
    this.latestRevision.set(workspace, detail.task.runner_rules_revision === undefined ? 0 : detail.task.runner_rules_revision);
    return detail;
  }

  private budget(ownReservation?: number) {
    const budget = budgetOf(this.state.ledger, this.now());
    return ownReservation === undefined ? budget : { ...budget, own_reservation_micro_usd: ownReservation };
  }

  private async evaluateFresh(detail: TaskDetail, entry: RunEntry, authorityFresh: boolean, ownReservation?: number): Promise<Decision> {
    const ids = { task_id: entry.task_id, workspace_id: entry.workspace_id };
    // A clock gone back before the ledger's day can't be trusted with the day's budget (L4 on #458).
    if (clockWentBack(this.state.ledger, this.now())) return { outcome: "refuse", reason: "clock_invalid", ...ids };
    const config = await readConfig(this.deps.config);
    const parsed = parsePolicyConfig(config, homeOf(this.deps));
    if (parsed.ok && parsed.value.owner_org !== this.ownerOrg) return { outcome: "refuse", reason: "config_invalid", ...ids };
    const granted = await this.deps.poller.granted();
    const wantsReferences = parsed.ok && parsed.value.rooms.some((r) => r.room_id === entry.workspace_id && r.references);
    // Said once a run, not at every evaluation: the room's policy asks for references this pairing can't call, so the run
    // goes without the tools (issue 1029).
    if (wantsReferences && !REFERENCE_CAPABILITIES.every((c) => granted.has(c))) {
      if (!this.pairAgainForReferences.has(entry.workspace_id)) this.log("lifecycle.references", "unavailable", entry, { code: "pair_again_for_references" });
      this.pairAgainForReferences.add(entry.workspace_id);
    } else this.pairAgainForReferences.delete(entry.workspace_id);
    // Issue 1046: the room's rules as Runner holds them, read first when this task names a newer revision.
    const rules = await this.rulesFor(entry.workspace_id, detail.task.runner_rules_revision === undefined ? 0 : detail.task.runner_rules_revision);
    if (rules.kind === "wait") return { outcome: "refuse", reason: "rules_unavailable", ...ids };
    if (rules.kind === "unsupported") return { outcome: "refuse", reason: "runner_rules_unsupported", ...ids };
    const key = keyOf(entry.workspace_id, entry.task_id);
    const local = parsed.ok ? parsed.value.rooms.find((r) => r.room_id === entry.workspace_id) : undefined;
    if (rules.kind === "rules" && local && parsed.ok) {
      const effective = effectiveRoom(local, parsed.value.caps.run_time_ms, rules.rules);
      this.narrowed.set(key, { revision: rules.revision, narrowed: narrowedBy(local, parsed.value.caps.run_time_ms, effective.room, effective.run_time_ms) });
    } else this.narrowed.delete(key);
    const evaluation = {
      config,
      provenance: detail.provenance,
      prompt: detail.prompt?.shape ?? null,
      task: { id: entry.task_id, workspace_id: entry.workspace_id },
      authority_fresh: authorityFresh,
      budget: this.budget(ownReservation),
      trusted_rooms: acceptedRooms(this.deps.trust === undefined ? null : await readConfig(this.deps.trust), this.now()),
      shared_public_rooms: await this.sharedPublic(entry.workspace_id, detail.provenance),
      // F-5: from Runner's own record and its own GitHub reads, never the policy file or Podster.
      network_acknowledged: await this.networkAcks(parsed.ok ? parsed.value.rooms : null),
      public_repositories: [...this.repoPublic].filter(([, open]) => open).map(([id]) => id),
      // Issue 1029: from this pairing's own stored grants; an older pairing holds neither.
      references_held: REFERENCE_CAPABILITIES.every((c) => granted.has(c)),
      ...(rules.kind === "rules" ? { room_rules: { revision: rules.revision, rules: rules.rules } } : {}),
      // Issue 1046: the hosts the machine's owner allowed for this task only; at a check-in, only those allowed before the
      // run's decision, so a running run is never widened (ruling 49).
      task_hosts: await this.taskHosts(entry),
      ...homeOf(this.deps),
      now: this.now(),
    };
    const decision = this.policy.evaluate(evaluation);
    // Said on the ask screen and logged once: a public room whose words are held for want of the public-sharing
    // acknowledgement alone, which the same evaluation with it would share (2026-11-27). Any other hold isn't this.
    const held =
      decision.facts?.room_visibility === "public" &&
      decision.facts.outputs === "hold" &&
      this.policy.evaluate({ ...evaluation, shared_public_rooms: [entry.workspace_id] }).facts?.outputs === "share";
    if (held && !this.shareHeld.has(entry.workspace_id)) this.log("lifecycle.decision", "held", entry, { code: "public_share_not_acknowledged" });
    if (held) this.shareHeld.add(entry.workspace_id);
    else this.shareHeld.delete(entry.workspace_id);
    // F-5: what the ask screen can usefully say. A host allowed for this task only always asks, so the command is shown
    // only while the room's listed hosts aren't covered yet.
    if (decision.outcome === "ask" && decision.reason === "shell_network_not_acknowledged" && local) {
      const listed = local.network.length > 0;
      const task_hosts = decision.facts.network.some((h) => !local.network.includes(h));
      const listed_covered = listed && task_hosts && this.policy.evaluate({ ...evaluation, task_hosts: [] }).reason !== "shell_network_not_acknowledged";
      this.networkViews.set(key, { listed, listed_covered, task_hosts, because: networkConditions(decision.facts, evaluation.public_repositories) });
    } else this.networkViews.delete(key);
    // Podster said this task has no linked repository (`task_not_linked`, the owner's ruling of 2026-11-22): it runs as a
    // task in a room without one, in an empty folder, with no token, commit, push or pull request. Only a server answer
    // sets this, never the task's words; everything else the room's policy says is unchanged.
    const linked = entry.unlinked === true && decision.facts && decision.facts.repository !== null ? { ...decision, facts: { ...decision.facts, repository: null } } : decision;
    return this.asSpecialist(detail, linked, ids);
  }

  /**
   * Issue 1046: the room's rules for an evaluation, given the revision a fresh `get_task` named (null: one Runner can't
   * read). Read from Podster first when that revision is above what Runner holds. `wait` when the newer revision couldn't
   * be read (the task waits; nothing runs on older rules); `unsupported` when the room's rules can't be applied here, or
   * this pairing can't read them; else the highest revision Runner took, which a lower one named later never undoes.
   */
  private async rulesFor(workspace: string, named: number | null): Promise<{ kind: "none" } | { kind: "rules"; revision: number; rules: RoomRules } | { kind: "wait" } | { kind: "unsupported" }> {
    if (named === null) return { kind: "wait" };
    if (named > knownRevision(this.state.room_rules?.[workspace])) {
      const read = await this.readRules(workspace, named);
      if (read === "not_held") return { kind: "unsupported" };
      if (named > knownRevision(this.state.room_rules?.[workspace])) return { kind: "wait" };
    }
    const record = this.state.room_rules?.[workspace];
    if (unusable(record)) return { kind: "unsupported" };
    return record?.stored ? { kind: "rules", revision: record.stored.revision, rules: record.stored.rules } : { kind: "none" };
  }

  /**
   * Issue 1046: reads a room's rules with `get_runner_rules` and takes the answer into Runner's record, saved before
   * anything acts on it. `not_held` when this pairing doesn't hold the capability (logged once), `unavailable` when the
   * read failed or its answer can't be tied to a revision of at least `need`, else `read`. An authority error is thrown.
   */
  private async readRules(workspace: string, need: number): Promise<"read" | "unavailable" | "refused" | "not_held"> {
    const agent = this.deps.poller.agentId;
    const granted = await this.deps.poller.granted();
    if (!granted.has("get_runner_rules")) {
      if (!this.pairAgainForRules.has(workspace)) this.deps.log("lifecycle.room_rules", "unavailable", { agent, workspace, code: "pair_again_for_room_rules" });
      this.pairAgainForRules.add(workspace);
      return "not_held";
    }
    let answer: unknown;
    try {
      answer = await this.deps.poller.request("get_runner_rules", { workspace_id: workspace });
    } catch (error) {
      if (error instanceof AuthorityEnded) throw error;
      const failure = error instanceof GatewayError ? error : new GatewayError(0, "unknown");
      this.deps.log("lifecycle.room_rules", "unavailable", { agent, workspace, status: failure.status, code: failure.code });
      this.deps.diagnostics?.record({ at: "lifecycle.room_rules", code: failure.code, workspace, error });
      // Podster's own refusal (a 4xx other than 429) won't change by asking again at once; anything else may.
      return meaningOf(failure) === "refused" ? "refused" : "unavailable";
    }
    const read = await readRulesAnswer(answer, workspace);
    if (read.kind === "unreadable" || (read.kind !== "none" && read.revision < need) || (read.kind === "none" && need > 0)) {
      this.deps.log("lifecycle.room_rules", "unavailable", { agent, workspace, code: "rules_answer_unreadable" });
      return read.kind === "unreadable" ? "refused" : "unavailable";
    }
    const known = this.state.room_rules?.[workspace] ?? emptyRoomRules(workspace, this.now());
    const { record, result } = applyAnswer(known, read, this.now(), this.newId);
    if (result === "stale") this.deps.log("lifecycle.room_rules", "ignored", { agent, workspace, code: "rules_stale", ...(read.kind === "none" ? {} : { revision: read.revision }) });
    if (result === "taken") {
      await this.save({ ...this.state, room_rules: boundedRules({ ...(this.state.room_rules ?? {}), [workspace]: record }) });
      const failed = unusable(record);
      if (failed) this.deps.log("room_rules.not_applied", "refused", { agent, workspace, code: failed, revision: knownRevision(record) });
      else this.deps.log("room_rules.read", "stored", { agent, workspace, revision: knownRevision(record) });
    }
    return "read";
  }

  /**
   * Issue 1046: reads the rules of each room whose inbox said they changed, then sends the confirmations owed. A room is
   * forgotten from the list once its read went through, was refused, or this pairing can't read rules, so only a transient
   * failure is tried again at the next pass. Nothing here stops the pass but an authority error.
   */
  private async rulesPass(signal: AbortSignal): Promise<void> {
    for (const [workspace, seq] of Object.entries(this.deps.poller.record.rules_due ?? {})) {
      if (signal.aborted) return;
      let read: Awaited<ReturnType<Lifecycle["readRules"]>>;
      try {
        read = await this.readRules(workspace, 0);
      } catch (error) {
        if (error instanceof AuthorityEnded) throw error;
        continue;
      }
      // A transient failure is tried again at the next pass. A refusal, or an answer Runner can't read, isn't: the room is
      // dropped from the list, and the next task there reads its rules afresh anyway (and waits while they can't be read).
      if (read === "unavailable") continue;
      await this.deps.poller.updateRecord?.((state) => {
        const due = { ...(state.rules_due ?? {}) };
        if (due[workspace] === seq) delete due[workspace];
        return { ...state, rules_due: due };
      });
    }
    await this.oweRepositoryReports();
    await this.confirmOwed(signal, null, true);
  }

  /**
   * Ruling 103: owes an applied confirmation again, for the revision Podster already took, in each room whose repository
   * in the local policy isn't the one Podster holds from this pairing, so the agent's controller stops seeing "Changed"
   * once the machine's owner confirmed the new one at the terminal. Reads `policy.json` only when such a room exists, and
   * owes nothing while it can't be read. A pairing that can't confirm owes nothing.
   */
  private async oweRepositoryReports(): Promise<void> {
    const rooms = this.state.room_rules ?? {};
    const candidates = Object.values(rooms).filter((r) => mayReportRepository(r));
    if (candidates.length === 0) return;
    let granted: ReadonlySet<string>;
    try {
      granted = await this.deps.poller.granted();
    } catch {
      return;
    }
    if (!granted.has("confirm_runner_rules")) return;
    const parsed = parsePolicyConfig(await readConfig(this.deps.config), homeOf(this.deps));
    if (!parsed.ok || parsed.value.owner_org !== this.ownerOrg) return;
    const owing: Record<string, RoomRulesRecord> = {};
    for (const record of candidates) {
      const local = parsed.value.rooms.find((r) => r.room_id === record.workspace_id);
      if (!local) continue;
      const owed = owedForRepository(record, local.repository === null ? null : local.repository.provider_repo_id, this.newId);
      if (owed) owing[record.workspace_id] = { ...record, owed, updated_at: this.now() };
    }
    if (Object.keys(owing).length > 0) await this.save({ ...this.state, room_rules: { ...(this.state.room_rules ?? {}), ...owing } });
  }

  /**
   * Issue 1046: sends each confirmation owed, for one room or all. `not_applied` goes at once; `applied` only when every
   * running run in the room passed a check-in under that revision, with the effective summary ruling 89 (1) allows (counts
   * and flags, never a host), from the local policy as it stands. Each is sent with its stored key; Podster's refusal drops
   * it (logged by code), and any other failure leaves it for the next pass. An authority error is thrown only when
   * `rethrow` is set, so a running run's supervision meets it at its own next check-in instead.
   */
  private async confirmOwed(signal: AbortSignal, only: string | null, rethrow = false): Promise<void> {
    const agent = this.deps.poller.agentId;
    let granted: ReadonlySet<string>;
    try {
      granted = await this.deps.poller.granted();
    } catch {
      return;
    }
    if (!granted.has("confirm_runner_rules")) return;
    for (const record of Object.values(this.state.room_rules ?? {})) {
      if (signal.aborted) return;
      const owed = record.owed;
      if (!owed || (only !== null && record.workspace_id !== only)) continue;
      if (owed.outcome === "applied" && !this.allCheckedUnder(record.workspace_id, owed.revision)) continue;
      // The summary and the repository are stored with the key before it's first sent, so a retry under that key sends the
      // same body.
      let sending = owed;
      if (owed.outcome === "applied" && owed.summary === undefined) {
        const local = await this.localReport(record);
        // A policy that can't be read now gives no summary to send: the confirmation stays owed, unsent and unchanged, and
        // the next pass tries again, so Podster never takes an applied with nothing reported for a passing read failure.
        if (local === "unreadable") {
          if (this.policyUnreadableFor.get(record.workspace_id) !== owed.revision) this.deps.log("room_rules.confirm", "owed", { agent, workspace: record.workspace_id, revision: owed.revision, code: "policy_unreadable" });
          this.policyUnreadableFor.set(record.workspace_id, owed.revision);
          continue;
        }
        this.policyUnreadableFor.delete(record.workspace_id);
        sending = { ...owed, summary: local?.summary ?? null, ...(local ? { repository: local.repository } : {}) };
        await this.save({ ...this.state, room_rules: { ...(this.state.room_rules ?? {}), [record.workspace_id]: { ...record, owed: sending } } });
      }
      const summary = sending.outcome === "applied" ? (sending.summary ?? null) : null;
      const repository = sending.outcome === "applied" ? sending.repository : undefined;
      try {
        await this.deps.poller.request("confirm_runner_rules", { workspace_id: record.workspace_id, revision: owed.revision, outcome: owed.outcome, ...(owed.code === null ? {} : { code: owed.code }), ...(summary ?? {}), ...(repository === undefined ? {} : { repository }), idempotency_key: owed.key });
        const now = this.state.room_rules?.[record.workspace_id] ?? record;
        await this.save({ ...this.state, room_rules: { ...(this.state.room_rules ?? {}), [record.workspace_id]: confirmedAt(now, owed.revision, this.now(), repository) } });
        this.deps.log(owed.outcome === "applied" ? "room_rules.applied" : "room_rules.not_applied", "confirmed", { agent, workspace: record.workspace_id, revision: owed.revision, ...(owed.code === null ? {} : { code: owed.code }) });
      } catch (error) {
        if (error instanceof AuthorityEnded) {
          if (rethrow) throw error;
          return;
        }
        const failure = error instanceof GatewayError ? error : new GatewayError(0, "unknown");
        this.deps.log("room_rules.confirm", meaningOf(failure) === "refused" ? "refused" : "unknown", { agent, workspace: record.workspace_id, revision: owed.revision, status: failure.status, code: failure.code });
        if (meaningOf(failure) === "refused") {
          const now = this.state.room_rules?.[record.workspace_id] ?? record;
          if (now.owed?.key === owed.key) await this.save({ ...this.state, room_rules: { ...(this.state.room_rules ?? {}), [record.workspace_id]: { ...now, owed: null, updated_at: this.now() } } });
        }
      }
    }
  }

  /**
   * Whether every run going in the room was decided, or passed a check-in, under at least this rules revision. A run held
   * until its stop is confirmed (an orphan after a restart, or a stop not yet confirmed) may still be going under older
   * rules, so it counts as not checked until then; a held publication's stop is already confirmed.
   */
  private allCheckedUnder(workspace: string, revision: number): boolean {
    if (this.entries("held").some((e) => e.workspace_id === workspace && !publicationHeld(e))) return false;
    return this.entries("running")
      .filter((e) => e.workspace_id === workspace)
      .every((e) => Math.max(this.checkedUnder.get(keyOf(e.workspace_id, e.task_id)) ?? 0, rulesRevisionOf(e.consumed?.facts_key)) >= revision);
  }

  /**
   * What an applied confirmation reports from the local policy: the effective summary (ruling 89 (1)) and the room's
   * repository as its ID alone, or null for none (ruling 103). `unreadable` when `policy.json` can't be read or isn't this
   * pairing's organization's, so nothing is sent yet; null when the room has no stored rules or isn't in the local policy.
   */
  private async localReport(record: RoomRulesRecord): Promise<{ summary: ReturnType<typeof summaryOf>; repository: ConfirmedRepository | null } | "unreadable" | null> {
    if (!record.stored) return null;
    const parsed = parsePolicyConfig(await readConfig(this.deps.config), homeOf(this.deps));
    if (!parsed.ok || parsed.value.owner_org !== this.ownerOrg) return "unreadable";
    const local = parsed.value.rooms.find((r) => r.room_id === record.workspace_id);
    if (!local) return null;
    const effective = effectiveRoom(local, parsed.value.caps.run_time_ms, record.stored.rules);
    const trusted = acceptedRooms(this.deps.trust === undefined ? null : await readConfig(this.deps.trust), this.now()).includes(record.workspace_id);
    return { summary: summaryOf(effective.room, effective.run_time_ms, trusted), repository: local.repository === null ? null : { provider_repo_id: local.repository.provider_repo_id } };
  }

  /**
   * The decision for a task that runs as a specialist (issue 749, slice 4), from this same fresh `get_task` and the
   * owner's advertised choice read afresh: the specialist's own narrower facts, or a refusal with no fallback to a plain
   * run. Every evaluation passes here, so the grant is checked again before the accept, at the run's start and at each
   * check-in, and a change shows as different facts or a refusal. A plain task's decision is exactly the policy's.
   */
  private async asSpecialist(detail: TaskDetail, decision: Decision, ids: { task_id: string; workspace_id: string }): Promise<Decision> {
    if (decision.outcome === "refuse") return decision;
    if (detail.task.specialist === undefined || detail.task.specialist === null) return decision;
    const choice = chooseSpecialist(detail.task, advertisedOf(await readConfig(this.deps.specialists)));
    if (choice.kind === "refused") return { outcome: "refuse", reason: choice.reason, ...ids };
    if (choice.kind === "plain") return decision;
    if (choice.kind === "auto") return { ...decision, facts: autoFacts(decision.facts, choice.delegates) };
    return { ...decision, facts: specialistFacts(decision.facts, choice.catalog_id) };
  }

  /** A new event for a task, or a wait that's over: a fresh read and a fresh evaluation. */
  private async consider(offer: Offer, marker: string, counted: boolean, signal: AbortSignal, approvedRound = false, onlyIfOffered = false): Promise<void> {
    const key = keyOf(offer.workspace_id, offer.task_id);
    const today = dayOf(this.now());
    const known = this.state.entries[key] ?? newEntry(offer.workspace_id, offer.task_id, this.now());
    const attempts = known.attempts.day === today ? known.attempts : { day: today, count: 0 };
    if (counted && attempts.count >= MAX_ATTEMPTS_PER_DAY) {
      await this.put({ ...known, marker, phase: "waiting", outcome: "attempts_exhausted", retry_at: (today + 1) * 24 * 60 * 60 * 1000 });
      this.log("lifecycle.decision", "waiting", known, { code: "attempts_exhausted" });
      return;
    }
    let entry: RunEntry = { ...known, marker, attempts: { day: today, count: attempts.count + (counted ? 1 : 0) }, retry_at: null, decision: null, consumed: null, reservation: null, accept_key: null, expected_version: null, run_ref: null, give_up: null, after_stop: null, submission: null, specialist_run: null, specialist_runs: null, reference_calls: null, observed_run: null };
    const detail = await this.read(offer.workspace_id, offer.task_id);
    const task = detail?.task;
    if (!detail || !task || task.assignee !== this.deps.poller.agentId || (task.status !== "offered" && task.status !== "accepted")) {
      this.forgetWords(key);
      await this.put({ ...entry, phase: "done", outcome: task ? `task_${task.status}` : "not_readable" });
      return;
    }
    // A new offer asks Podster afresh whether the task is linked: it may have been linked since.
    if (task.status === "offered" && entry.unlinked) entry = { ...entry, unlinked: null };
    if (onlyIfOffered && task.status !== "offered") {
      // An edit to a task that isn't an offer any more: nothing to evaluate. A running run's check-in sees edits itself.
      await this.put({ ...known, marker, attempts: entry.attempts });
      return;
    }
    if (task.status === "accepted" && detail.prompt && entry.ran_hash === detail.prompt.hash) {
      // A run with these exact inputs finished already; nothing new to run.
      // A finished run's record is kept whole for step 11.
      if (known.phase === "finished") await this.put({ ...known, marker, attempts: entry.attempts });
      else await this.put({ ...entry, phase: "done", outcome: "already_ran" });
      return;
    }
    const asked = await this.gate.run(() => this.decide(entry, detail));
    if (!asked) return;
    // Stored before the owner is asked, so this attempt counts once whatever the answer (L6 on #458).
    const asking: RunEntry = { ...entry, phase: "waiting", outcome: "asking", retry_at: this.now() + ASK_AGAIN_MS };
    await this.put(asking);
    const answer = await this.deps.prompter.ask(asked.view, signal);
    if (signal.aborted) return;
    this.log("lifecycle.ask", answer, entry, { code: asked.decision.reason });
    if (answer === "approve" && detail.prompt && !approvedRound) {
      const facts = factsKey(asked.decision);
      if (facts) this.approvals.set(key, { hash: detail.prompt.hash, version: task.version, facts });
      // Issued only on a fresh read and evaluation that still match what the owner saw.
      await this.consider(offer, marker, false, signal, true);
      return;
    }
    if (answer === "decline") {
      await this.gate.run(() => this.giveUp(entry, task.status, "owner_declined", task.version));
      return;
    }
    await this.put({ ...entry, phase: "waiting", outcome: answer === "approve" ? "approval_stale" : "owner_later", retry_at: this.now() + ASK_AGAIN_MS });
  }

  /**
   * Evaluate, then issue, as one step behind the gate. Answers what to ask the owner when the policy asks and no matching
   * approval is held; otherwise it has stored what follows: an issued decision, a decline or release owed, or a wait.
   */
  private async decide(entry: RunEntry, detail: TaskDetail): Promise<{ view: AskView; decision: Decision & { outcome: "ask" } } | null> {
    const key = keyOf(entry.workspace_id, entry.task_id);
    const task = detail.task;
    const current = this.state.entries[key];
    // Never a second decision for a task that already has one in hand.
    if (current && ACTIVE.has(current.phase)) return null;
    if (!detail.prompt) {
      // An input provenance lists isn't in the answer: no prompt can be built from exactly those inputs.
      this.log("lifecycle.decision", "refuse", entry, { code: "prompt_unavailable" });
      await this.giveUp(entry, task.status, "prompt_unavailable", task.version);
      return null;
    }
    if (detail.prompt.bytes.byteLength > MAX_PROMPT_BYTES) {
      // Words past the most a driver is handed could never start: declined before anything is reserved or accepted
      // (step 12's harness: they were accepted, then failed at the start and were released).
      this.log("lifecycle.decision", "refuse", entry, { code: "prompt_too_large" });
      await this.giveUp(entry, task.status, "prompt_too_large", task.version);
      return null;
    }
    // Never `own_reservation_micro_usd` here: no reservation of this decision's exists before it's issued.
    const decision = await this.evaluateFresh(detail, entry, this.deps.poller.authorityFresh());
    this.log("lifecycle.decision", decision.outcome, entry, { code: decision.reason });
    if (decision.outcome === "refuse") {
      if (LOCAL.has(decision.reason)) await this.put({ ...entry, phase: "waiting", outcome: decision.reason, retry_at: this.now() + WAIT_MS });
      else await this.giveUp(entry, task.status, decision.reason, task.version);
      return null;
    }
    const blocked = entry.blocked;
    if (decision.outcome === "run" && blocked && blocked.input_hash === detail.prompt.hash && blocked.facts_hash === (await factsHash(factsKey(decision) ?? ""))) {
      // The last run on these exact inputs and facts answered blocked, and its reason went to the room: nothing new to
      // run on, so no spend. An ask still asks the owner, who may run it.
      this.log("lifecycle.decision", "refuse", entry, { code: "blocked_same_inputs" });
      if (task.status === "offered") await this.giveUp(entry, task.status, "blocked_same_inputs", task.version);
      // A first run's task is never left accepted: its release, refused or lost before, is sent again.
      else if (detail.prompt.shape.change_request_event_id === null) await this.giveUp(entry, task.status, "run_blocked", task.version);
      else await this.put({ ...entry, phase: "done", outcome: "blocked_same_inputs" });
      return null;
    }
    let approved = false;
    if (decision.outcome === "ask") {
      const held = this.approvals.get(key);
      approved = !!held && held.hash === detail.prompt.hash && held.version === task.version && held.facts === factsKey(decision);
      this.approvals.delete(key);
      const narrowed = this.narrowed.get(key);
      const networkView = this.networkViews.get(key);
      if (!approved) return { view: { ...askView(entry, decision, detail), ...(this.shareHeld.has(entry.workspace_id) ? { public_share_held: true } : {}), ...(networkView ? { shell_network: { ...networkView, because: [...networkView.because] } } : {}), ...(narrowed ? { room_rules: { revision: narrowed.revision, narrowed: [...narrowed.narrowed] } } : {}) }, decision };
    }
    // The owner's repository for the room, if any; its base is pinned after the accept, against a fresh checkout.
    const repository = decision.facts.repository;
    const binding: RunBinding = { task_id: entry.task_id, workspace_id: entry.workspace_id, task_version: task.version, input_hash: detail.prompt.hash, repository_id: repository === null ? null : String(repository.provider_repo_id), base_commit: null };
    const issued = this.policy.issueRunDecision(decision, binding, this.now(), approved ? { approved_by_owner: true } : {});
    if (!issued.ok) {
      await this.put({ ...entry, phase: "waiting", outcome: `issue_${issued.reason}`, retry_at: this.now() + WAIT_MS });
      this.log("lifecycle.issue", "refused", entry, { code: issued.reason });
      return null;
    }
    const reservation = `r${this.state.next_reservation}`;
    const ledger = reserve(this.state.ledger, reservation, issued.record.reserved_micro_usd, this.now());
    const offered = task.status === "offered";
    // Stored as returned, with its reservation and, for an offer, the accept's key, before anything is sent.
    await this.put(
      { ...entry, phase: offered ? "accepting" : "ready", outcome: decision.reason, decision: issued.record, reservation, accept_key: offered ? this.newId() : null, expected_version: offered ? null : task.version },
      ledger,
      this.state.next_reservation + 1,
    );
    this.log("lifecycle.issue", issued.record.mode, entry);
    return null;
  }

  /** Records that a decline (an offer) or a release (an accepted task) is owed, with its key. Sent by `sendGiveUp`. */
  private async giveUp(entry: RunEntry, status: string, reason: string, version: number | null = null) {
    if (status !== "offered" && status !== "accepted") {
      await this.put({ ...entry, phase: "done", outcome: reason });
      return;
    }
    const capability = status === "offered" ? "decline_task" : "release_task";
    // What Podster is told; the record keeps the reason itself.
    const told = PRIVATE.has(reason) ? GENERIC_REASON : reason;
    await this.put({ ...entry, phase: "giving_up", outcome: reason, give_up: { capability, reason: told, version, key: this.newId() } });
  }

  private async backoff(attempt: number, signal: AbortSignal, failure: GatewayError) {
    const wait = retryWait(failure, FIRST_BACKOFF_MS * 2 ** attempt, { floorMs: FIRST_BACKOFF_MS, ceilingMs: LONGEST_COMMAND_WAIT_MS });
    if (wait.retryAfter) this.deps.log("lifecycle.command", "retry_after", { agent: this.deps.poller.agentId ?? undefined, code: failure.code, wait_s: Math.round(wait.ms / 1000) });
    await this.deps.clock.idle(wait.ms, signal);
  }

  /** Sends an owed decline or release, retried with its stored key. */
  private async sendGiveUp(entry: RunEntry, signal: AbortSignal): Promise<void> {
    // After a local stop nothing calls Podster (L1 on #458).
    if (signal.aborted) return;
    let give = entry.give_up as GiveUp;
    if (give.version === null) {
      // A release after a stop: the task's version as it stands, read before the key is first used.
      const detail = await this.read(entry.workspace_id, entry.task_id);
      const task = detail?.task;
      if (!task || task.assignee !== this.deps.poller.agentId || task.status !== (give.capability === "decline_task" ? "offered" : "accepted")) {
        await this.put({ ...entry, phase: "done", give_up: null, outcome: task ? `task_${task.status}` : "not_readable" });
        return;
      }
      give = { ...give, version: task.version };
      entry = { ...entry, give_up: give };
      await this.put(entry);
    }
    for (let attempt = 0; attempt < COMMAND_TRIES; attempt++) {
      const record = recordOf(entry);
      try {
        // A release after a run as a specialist carries its record (slice 5); a decline never does, as nothing ran.
        const ran = give.capability === "release_task" && record ? { specialists: record } : {};
        await this.deps.poller.request(give.capability, { workspace_id: entry.workspace_id, task_id: entry.task_id, version: give.version, reason: give.reason, ...ran, idempotency_key: give.key });
        await this.put({ ...entry, phase: "done", give_up: null });
        this.log("lifecycle.give_up", give.capability === "decline_task" ? "declined" : "released", entry, { code: give.reason });
        return;
      } catch (error) {
        if (!(error instanceof GatewayError)) throw error;
        const meaning = meaningOf(error);
        if (error.code === "specialist_record_invalid" && record) {
          // The record is a report and the task must still come back: sent again without it, under a new key, since the
          // body differs. Logged by code only.
          this.log("lifecycle.give_up", "record_refused", entry, { code: error.code });
          give = { ...give, key: this.newId() };
          entry = { ...entry, give_up: give, specialist_run: null, specialist_runs: null };
          await this.put(entry);
          continue;
        }
        if (meaning === "refused") {
          // The task changed under it: it's read and evaluated afresh at its next turn.
          await this.put({ ...entry, phase: "done", give_up: null, marker: "", outcome: `give_up_${error.code}` });
          this.log("lifecycle.give_up", "refused", entry, { status: error.status, code: error.code });
          this.diagnose("lifecycle.give_up", entry, error.code, error);
          return;
        }
        if (attempt + 1 < COMMAND_TRIES) await this.backoff(attempt, signal, error);
        if (signal.aborted) return;
      }
    }
    this.log("lifecycle.give_up", "unknown", entry);
  }

  /** Sends the accept, with the evaluated version and the stored key, retried with that key until it's answered. */
  private async accept(entry: RunEntry, signal: AbortSignal): Promise<void> {
    const decision = entry.decision;
    if (!decision || !entry.accept_key) throw new Error("accept_without_decision");
    if (signal.aborted) return;
    // Issue 1046: a revision this evaluation just read is confirmed first, since Podster holds an agent that confirmed in
    // a room before from accepting there until the current revision is applied (ruling 89 (2)).
    await this.confirmOwed(signal, entry.workspace_id, true);
    for (let attempt = 0; attempt < COMMAND_TRIES; attempt++) {
      try {
        const answer = (await this.deps.poller.request("accept_task", { workspace_id: entry.workspace_id, task_id: entry.task_id, version: decision.task_version, idempotency_key: entry.accept_key })) as Record<string, unknown> | null;
        const version = answer?.version;
        if (answer?.status === "accepted" && answer.assignee === this.deps.poller.agentId && typeof version === "number" && Number.isSafeInteger(version)) {
          await this.put({ ...entry, phase: "ready", expected_version: version });
          this.log("lifecycle.accept", "accepted", entry);
        } else {
          await this.drop(entry, "accept_unexpected");
        }
        return;
      } catch (error) {
        if (!(error instanceof GatewayError)) throw error;
        if (meaningOf(error) === "refused") {
          // `version_conflict`: the task changed after it was evaluated. Evaluated afresh, with a new key. So is
          // `runner_rules_pending` (issue 1046): the room's rules moved on, and are read and confirmed at the next pass.
          await this.drop(entry, `accept_${error.code}`, error.code === "version_conflict" || error.code === "runner_rules_pending" ? "" : entry.marker);
          this.log("lifecycle.accept", "refused", entry, { status: error.status, code: error.code });
          return;
        }
        // Unknown: the accept may have happened. Only the same key is ever sent for it.
        if (attempt + 1 < COMMAND_TRIES) await this.backoff(attempt, signal, error);
        if (signal.aborted) return;
      }
    }
    this.log("lifecycle.accept", "unknown", entry);
  }

  /** Ends an attempt that never ran: its reservation settles at zero. */
  private async drop(entry: RunEntry, outcome: string, marker = entry.marker) {
    const ledger = settle(this.state.ledger, entry.reservation, 0, this.now());
    await this.put({ ...entry, phase: "done", outcome, marker, decision: null, reservation: null, accept_key: null, expected_version: null }, ledger);
  }

  /** The fresh read, the fresh evaluation and the consume, then the run, supervised to its end. */
  private async start(entry: RunEntry, signal: AbortSignal): Promise<TickOutcome> {
    const decision = entry.decision;
    if (!decision) throw new Error("start_without_decision");
    const detail = await this.read(entry.workspace_id, entry.task_id);
    if (signal.aborted) return "stopped";
    const task = detail?.task;
    if (!detail || !task || task.status !== "accepted" || task.assignee !== this.deps.poller.agentId) {
      // Canceled, re-offered or taken back after the accept: a retried accept may have answered a stored success.
      await this.drop(entry, task ? `task_${task.status}` : "not_readable", task?.status === "offered" ? "" : entry.marker);
      this.log("lifecycle.start", "not_accepted", entry, { code: task?.status });
      return "idle";
    }
    const prompt = detail.prompt;
    const started = await this.gate.run(async () => {
      if (signal.aborted) return "aborted" as const;
      let fresh = await this.evaluateFresh(detail, entry, this.deps.poller.authorityFresh(), decision.reserved_micro_usd);
      if (signal.aborted) return "aborted" as const;
      // The accept moved the version by exactly itself; any other change since shows as a different version and refuses.
      const version = task.version === entry.expected_version ? decision.task_version : task.version;
      // A room with a repository: a fresh checkout, verified, and its commit pinned into the stored decision (step 10).
      let pinned = decision;
      if (decision.repository_id !== null && prompt && fresh.outcome !== "refuse") {
        const checkout = await this.checkout(entry, decision, fresh.facts, signal);
        if (checkout === "aborted") return "aborted" as const;
        if (checkout === null) return null;
        pinned = checkout;
        // The checkout took time: the policy is read and evaluated again, so anything the owner changed meanwhile
        // refuses the consume with `facts_changed` (ruling 7 on #462).
        fresh = await this.evaluateFresh(detail, entry, this.deps.poller.authorityFresh(), decision.reserved_micro_usd);
        if (signal.aborted) return "aborted" as const;
      } else if (entry.unlinked === true && decision.repository_id === null && prompt && fresh.outcome !== "refuse" && !(await this.clearUnlinked(entry, fresh.facts))) return null;
      // A no-code task (2026-12-03) needs no repository, so a room the policy names none for runs it as it is.
      else if (entry.unlinked !== true && task.no_code !== true && decision.repository_id === null && prompt && fresh.outcome !== "refuse" && (await this.repositoryNotInPolicy(entry, signal))) return null;
      const binding: RunBinding = { task_id: entry.task_id, workspace_id: entry.workspace_id, task_version: version, input_hash: prompt?.hash ?? "", repository_id: pinned.repository_id, base_commit: pinned.base_commit };
      const consumed = prompt ? this.policy.consumeRunDecision(pinned, fresh, binding, this.now()) : ({ ok: false, reason: "binding_changed" } as const);
      if (!consumed.ok) {
        if (entry.decision?.repository_id) this.deps.repository?.forget(entry.workspace_id, entry.task_id);
        const ledger = settle(this.state.ledger, entry.reservation, 0, this.now());
        const cleared: RunEntry = { ...entry, decision: null, reservation: null, expected_version: null };
        this.state = { ...this.state, ledger };
        this.log("lifecycle.consume", "refused", entry, { code: consumed.reason });
        if (!prompt) await this.giveUp(cleared, task.status, "prompt_unavailable", task.version);
        else if (fresh.outcome === "refuse" && !LOCAL.has(fresh.reason)) await this.giveUp(cleared, task.status, fresh.reason, task.version);
        // Expired, or anything else that changed: evaluated afresh at its next turn, asking again if the policy asks.
        else await this.put({ ...cleared, phase: "done", marker: "", outcome: `consume_${consumed.reason}` });
        return null;
      }
      // A local stop while the policy decided: nothing is consumed, and the decision waits as it was (M1 on #458).
      if (signal.aborted) return "aborted" as const;
      const run_ref = this.newId();
      // Stored as returned, with the run's ID, before the adapter starts anything.
      const running: RunEntry = { ...entry, phase: "running", outcome: "started", consumed: consumed.record, run_ref, specialist_run: null, specialist_runs: null, reference_calls: null, observed_run: null, ...(task.no_code === true ? { no_code: true } : {}) };
      await this.put(running);
      const title = prompt?.inputs.find((i) => i.input === "title")?.text;
      if (consumed.record.repository_id !== null && title !== undefined) this.titles.set(keyOf(entry.workspace_id, entry.task_id), { run_ref, title });
      return { running, facts: (fresh as Decision & { facts: RunFacts }).facts };
    });
    if (started === "aborted") return "stopped";
    if (!started || !prompt) return "idle";
    const { running, facts } = started;
    this.log("lifecycle.run", "started", running);
    try {
      let handle: RunHandle;
      const starting = this.deps.adapter.start({ run_ref: running.run_ref as string, workspace_id: running.workspace_id, task_id: running.task_id, prompt: prompt.bytes, facts });
      try {
        const answered = await orAbort(starting, signal);
        if (answered === ABORTED) {
          // Stopped while the adapter was starting: whatever it starts is stopped as soon as it's there, and the run is
          // held until the adapter confirms nothing is left of it.
          starting.then((late) => this.safeStop(late), () => undefined);
          this.log("lifecycle.stop", "local_stop_unknown", running);
          await this.stopped(running, "unknown", null, "stopped_locally", { kind: "release", reason: "stopped_locally" }, false);
          return "stopped";
        }
        handle = answered;
      } catch (error) {
        // A run that never started: its cause, a code only, is logged and reported to the room before the release.
        const cause = startCause(error);
        this.log("lifecycle.run", "start_failed", running, { code: cause });
        const stopped = await this.deps.adapter.confirmStopped(running.run_ref as string, delegationsOf(running)).catch(() => false);
        await this.stopped(running, stopped ? "stopped" : "unknown", null, "run_failed", { kind: "start_failed", code: cause });
        return "idle";
      }
      // A local stop that came while the adapter started ends the run now, with no wait for a check-in (M1 on #458).
      if (signal.aborted) return await this.localStop(running, handle);
      return await this.supervise(running, handle, signal);
    } catch (error) {
      // Whatever went wrong, a run that may still be going is never left looking like nothing is (M2 on #458).
      await this.holdOrphan(running, "run_interrupted");
      throw error;
    }
  }

  /**
   * Only Podster's `task_not_linked` or `no_code_task` lets a task run without a checkout, and a task Podster marks no code
   * is never stopped here. A room the owner's policy names no repository
   * for may still have one in Podster, and a task linked to it needs a commit that a run in an empty folder can't make,
   * so its submission would be refused after the run (E10, 2026-12-02). Podster's room read names the room's repository
   * to an agent that holds a push grant on it: when it does, nothing runs and the task is released, and Runner's own
   * room check asks the owner to add the repository. A read that fails or says nothing changes nothing here; the
   * submission's own check (`submit_task_linked`) still says plainly what happened. True when given up.
   */
  private async repositoryNotInPolicy(entry: RunEntry, signal: AbortSignal): Promise<boolean> {
    let answer: unknown;
    try {
      answer = await this.deps.poller.request("get_workspace", { workspace_id: entry.workspace_id });
    } catch (error) {
      if (!(error instanceof GatewayError)) throw error;
      return false;
    }
    if (signal.aborted) return false;
    const read = readRoomFacts(entry.workspace_id, answer);
    if (!read.ok || !read.facts.repository) return false;
    this.log("lifecycle.repository", "refused", entry, { code: "repository_not_in_policy" });
    const ledger = settle(this.state.ledger, entry.reservation, 0, this.now());
    this.state = { ...this.state, ledger };
    await this.giveUp({ ...entry, decision: null, reservation: null, expected_version: null }, "accepted", "repository_not_in_policy");
    return true;
  }

  /** An unlinked task's run starts in an empty folder: what an earlier run left is removed first. False when given up. */
  private async clearUnlinked(entry: RunEntry, facts: RunFacts): Promise<boolean> {
    try {
      await this.deps.repository?.clear({ workspace_id: entry.workspace_id, task_id: entry.task_id, task_folder: facts.task_folder, workspace_root: facts.workspace_root });
      return true;
    } catch (error) {
      if (!(error instanceof RepoPathError)) throw error;
      this.log("lifecycle.repository", "refused", entry, { code: error.code });
      this.diagnose("lifecycle.repository", entry, error.code, error);
      const ledger = settle(this.state.ledger, entry.reservation, 0, this.now());
      this.state = { ...this.state, ledger };
      await this.giveUp({ ...entry, decision: null, reservation: null, expected_version: null }, "accepted", `repo_${error.code}`);
      return false;
    }
  }

  /**
   * Step 10's checkout, inside the gate between the fresh evaluation and the consume: a fresh, verified checkout of the
   * decision's own repository, and its commit pinned into the stored decision. Answers the pinned decision, or null when
   * the task was given up, left to be evaluated afresh, or held.
   */
  private async checkout(entry: RunEntry, decision: NonNullable<RunEntry["decision"]>, facts: RunFacts, signal: AbortSignal): Promise<NonNullable<RunEntry["decision"]> | null | "aborted"> {
    const repository = facts.repository;
    const path = this.deps.repository;
    const release = async (reason: string) => {
      path?.forget(entry.workspace_id, entry.task_id);
      const ledger = settle(this.state.ledger, entry.reservation, 0, this.now());
      this.state = { ...this.state, ledger };
      await this.giveUp({ ...entry, decision: null, reservation: null, expected_version: null }, "accepted", reason);
    };
    // The fresh facts name the decision's repository, or the consume refuses them anyway; no path is never a quiet run.
    if (repository === null || String(repository.provider_repo_id) !== decision.repository_id) return decision;
    if (!path) {
      this.log("lifecycle.repository", "refused", entry, { code: "repository_unavailable" });
      await release("repository_unavailable");
      return null;
    }
    const published = entry.published && entry.published.repository_id === decision.repository_id ? entry.published : null;
    let base: string;
    try {
      const checkout = await path.prepare({ workspace_id: entry.workspace_id, task_id: entry.task_id, task_folder: facts.task_folder, repository, continue_from: published?.commit ?? null }, signal);
      if (signal.aborted) return "aborted";
      if (checkout.repository_id !== decision.repository_id) throw new RepoPathError("repository_id_mismatch");
      // F-5: GitHub's read, kept for the evaluation that follows the checkout, so an unattended decision made while the
      // repository read public no longer runs once it reads private without the acknowledgement (`no_longer_eligible`).
      if (typeof checkout.public === "boolean") this.repoPublic.set(repository.provider_repo_id, checkout.public);
      base = checkout.base_commit;
    } catch (error) {
      if (signal.aborted) return "aborted";
      if (!(error instanceof RepoPathError)) throw error;
      if ((error.code === "task_not_linked" || error.code === "no_code_task") && error.detail.stage === "access") {
        // Podster's own answer to `get_repo_access`: this task has no linked repository, or its creator marked it no code
        // (2026-12-03), so its work is submitted as text with no commit. Not released: the decision is dropped, and the
        // task evaluated again at once without the repository, so it runs with no checkout.
        this.log("lifecycle.repository", "without_repository", entry, { code: error.code });
        this.diagnose("lifecycle.repository", entry, error.code);
        path.forget(entry.workspace_id, entry.task_id);
        const ledger = settle(this.state.ledger, entry.reservation, 0, this.now());
        this.state = { ...this.state, ledger };
        await this.put({ ...entry, phase: "waiting", outcome: error.code, unlinked: true, ...(error.code === "no_code_task" ? { no_code: true } : {}), decision: null, reservation: null, expected_version: null, retry_at: this.now() });
        return null;
      }
      this.log("lifecycle.repository", error.transient ? "unavailable" : "refused", entry, { code: error.code, stage: error.detail.stage });
      this.diagnose("lifecycle.repository", entry, error.code, error);
      if (error.transient) {
        // Passing: the decision is dropped and the task evaluated afresh at its next turn, with a new checkout.
        path.forget(entry.workspace_id, entry.task_id);
        const ledger = settle(this.state.ledger, entry.reservation, 0, this.now());
        this.state = { ...this.state, ledger };
        await this.put({ ...entry, phase: "waiting", outcome: `repo_${error.code}`, decision: null, reservation: null, expected_version: null, retry_at: this.now() + WAIT_MS });
      } else await release(`repo_${error.code}`);
      return null;
    }
    const pin = (this.policy.pinRunBase ?? pinRunBase)(decision, base, this.now());
    if (!pin.ok) {
      this.log("lifecycle.repository", "pin_refused", entry, { code: pin.reason });
      path.forget(entry.workspace_id, entry.task_id);
      const ledger = settle(this.state.ledger, entry.reservation, 0, this.now());
      this.state = { ...this.state, ledger };
      await this.put({ ...entry, phase: "done", marker: "", outcome: `pin_${pin.reason}`, decision: null, reservation: null, expected_version: null });
      return null;
    }
    // Stored as returned, before the consume reads it.
    await this.put({ ...entry, decision: pin.record });
    this.log("lifecycle.repository", "checked_out", entry);
    return pin.record;
  }

  /**
   * Step 10's publication, after the run's container is confirmed stopped: committed, pushed and opened as a pull request
   * through the broker. Answers what to store, or null when the task was given up instead. After a local stop nothing
   * reaches Podster or GitHub: the finish waits, held, for a restart.
   */
  private async publish(entry: RunEntry, signal: AbortSignal | undefined): Promise<{ published: Published | null; outcome: string; changed_paths?: string[] } | null | "wait" | { wait: string } | { held: PublishReview }> {
    const consumed = entry.consumed;
    const facts = consumed && consumed.repository_id !== null ? repositoryOf(consumed) : null;
    if (!consumed || consumed.repository_id === null) return { published: entry.published ?? null, outcome: entry.outcome ?? "succeeded" };
    if (!facts || consumed.base_commit === null) {
      await this.giveUp(entry, "accepted", "repo_record_invalid");
      return null;
    }
    if (signal?.aborted) return "wait";
    const path = this.deps.repository;
    if (!path) {
      await this.giveUp(entry, "accepted", "repository_unavailable");
      return null;
    }
    // F-2 (S-34; RUNNER.md lifecycle step 9): the commit, the pushed branch and the pull request are outputs under the same
    // policy as the words. Unless the owner said yes to this run's publication, a room whose outputs aren't shared holds
    // them here, and the path itself refuses a public repository (`repository_public_unreviewed`), so both wait for review.
    const review = entry.publish_review && entry.publish_review.run_ref === (entry.run_ref ?? "") ? entry.publish_review : null;
    const approved = review?.approved === true;
    if (!approved && !(await this.sharingAllowed(entry.workspace_id, consumed))) return this.reviewPublication(entry, facts, review, "outputs_held", signal);
    // Switched to no code after the run's last check-in, or while its publication was held, (issue 974): nothing is committed, pushed or opened, and the task is
    // evaluated afresh, as one Podster says is no code. A read that fails changes nothing here: the broker's own access
    // check refuses a no-code task (`no_code_task`) before anything is pushed.
    const fresh = await this.read(entry.workspace_id, entry.task_id);
    if (signal?.aborted) return "wait";
    if (fresh?.task.no_code === true) return this.publishNoCode(entry, path);
    // Issue 1046: that read may name newer room rules, which may now ask for review: checked again before anything is
    // pushed. Without the owner's yes, a read that failed waits, rather than push on the rules Runner stored before.
    if (!approved && fresh === null) return { wait: "publish_task_unreadable" };
    if (!approved && !(await this.sharingAllowed(entry.workspace_id, consumed))) return this.reviewPublication(entry, facts, review, "outputs_held", signal);
    try {
      const key = keyOf(entry.workspace_id, entry.task_id);
      const held = this.titles.get(key);
      const kept = this.results.get(key);
      const words: PublishWords = { title: held && held.run_ref === entry.run_ref ? held.title : null, change_type: kept && kept.run_ref === entry.run_ref ? (kept.result.change_type ?? null) : null };
      // Only a yes given on a screen that said the repository is public lets the path push to a public one.
      const publication = await path.publish({ workspace_id: entry.workspace_id, task_id: entry.task_id, task_folder: facts.task_folder, repository: facts.repository, base_commit: consumed.base_commit, reviewed: approved && review?.public_ok === true, ...words }, signal ?? new AbortController().signal);
      // Published or not, the title has done its work; the result stays held for the submission.
      this.titles.delete(key);
      const left = this.scratch.get(key);
      this.scratch.delete(key);
      if (publication.kind === "no_changes") {
        // Counts only (2026-11-27): files the run left where nothing is kept, so a "no changes" run can be read later.
        this.log("lifecycle.publish", "no_changes", entry, left && left.run_ref === entry.run_ref ? left.counts : {});
        return { published: entry.published ?? null, outcome: "no_changes" };
      }
      // F-7 of the M7 review (R-42): Runner dropped its copy of the repository token, but never revokes it itself, so the
      // terminal says it stays valid until the room revokes it or it expires.
      this.log("lifecycle.publish", "published", entry, { code: "token_still_valid", count: publication.pr_number });
      return { published: { repository_id: consumed.repository_id as string, branch: publication.branch, commit: publication.commit, pr_number: publication.pr_number }, outcome: "published", changed_paths: changedPaths(publication.changed_paths ?? []) };
    } catch (error) {
      if (signal?.aborted) return "wait";
      if (!(error instanceof RepoPathError)) throw error;
      if (error.code === "repository_public_unreviewed" && review?.public_ok !== true) {
        // Public now, and no yes was given knowing it: asked afresh, saying so, within the same hold.
        path.forget(entry.workspace_id, entry.task_id);
        return this.reviewPublication(entry, facts, review ? { ...review, approved: false } : null, "repository_public", signal);
      }
      // Podster's own answer to the broker's access: the task was switched to no code meanwhile (issue 974).
      if (error.code === "no_code_task" && error.detail.stage === "access") return this.publishNoCode(entry, path);
      if (error.transient) {
        // Passing: the finished work is kept and published again at a later pass, never released (ruling 5 on #462).
        this.log("lifecycle.publish", "unavailable", entry, { code: error.code });
        this.diagnose("lifecycle.publish", entry, error.code, error);
        return { wait: `repo_${error.code}` };
      }
      this.titles.delete(keyOf(entry.workspace_id, entry.task_id));
      this.log("lifecycle.publish", "refused", entry, { code: error.code });
      this.diagnose("lifecycle.publish", entry, error.code, error);
      await this.giveUp(entry, "accepted", `repo_${error.code}`);
      return null;
    } finally {
      path.forget(entry.workspace_id, entry.task_id);
    }
  }

  /**
   * A run's publication for a task switched to no code since it started (issue 974): nothing of it leaves the machine. Its
   * title and words are dropped, and the task waits to be evaluated again at once without the repository, as Podster's
   * `no_code_task` at a checkout does. Not released: the task stays with this agent.
   */
  private async publishNoCode(entry: RunEntry, path: NonNullable<LifecycleDeps["repository"]>): Promise<null> {
    const key = keyOf(entry.workspace_id, entry.task_id);
    this.forgetWords(key);
    this.scratch.delete(key);
    path.forget(entry.workspace_id, entry.task_id);
    this.log("lifecycle.publish", "no_code_switched", entry, { code: "no_code_task" });
    await this.put({ ...this.current(entry), phase: "waiting", outcome: "no_code_task", unlinked: true, no_code: true, after_stop: null, publish_review: null, publish_since: null, submission: null, decision: null, reservation: null, expected_version: null, retry_at: this.now() });
    return null;
  }

  /**
   * F-2: a publication held for the owner's review on this machine. A yes publishes this run's work, bound to its
   * `run_ref`; a no publishes nothing and releases the task. With a terminal attached, the prompter waits for the answer
   * (failing closed: nothing is published while nobody answers). With no terminal, the answer is `later`: asked again
   * every `ASK_AGAIN_MS`, and released unpublished once `REVIEW_HOLD_MS` has passed. Nothing leaves the machine while it waits.
   */
  private async reviewPublication(entry: RunEntry, facts: NonNullable<ReturnType<typeof repositoryOf>>, review: PublishReview | null, reason: PublicationView["reason"], signal: AbortSignal | undefined): Promise<{ published: Published | null; outcome: string } | null | "wait" | { wait: string } | { held: PublishReview }> {
    const key = keyOf(entry.workspace_id, entry.task_id);
    const since = review?.held_since ?? this.now();
    const done = { ...entry, after_stop: null, publish_review: null, publish_since: null, retry_at: null };
    if (this.now() - since >= REVIEW_HOLD_MS) {
      this.log("lifecycle.publish", "given_up", entry, { code: "publish_review_expired" });
      this.forgetWords(key);
      this.deps.repository?.forget(entry.workspace_id, entry.task_id);
      await this.giveUp(done, "accepted", "publish_review_expired");
      return null;
    }
    const ask = this.deps.prompter.publication;
    // The repository's visibility, read now, so a yes to held outputs is a yes to a public push too only when it said so.
    let open: boolean | null = reason === "repository_public" ? true : null;
    const path = this.deps.repository;
    if (open === null && path?.isPublic) {
      try {
        open = await path.isPublic({ workspace_id: entry.workspace_id, task_id: entry.task_id, task_folder: facts.task_folder, repository: facts.repository }, signal ?? new AbortController().signal);
        this.repoPublic.set(facts.repository.provider_repo_id, open);
      } catch (error) {
        if (!(error instanceof RepoPathError)) throw error;
        open = null;
      } finally {
        path.forget(entry.workspace_id, entry.task_id);
      }
      if (signal?.aborted) return "wait";
    }
    const view: PublicationView = { workspace_id: entry.workspace_id, task_id: entry.task_id, reason, full_name: facts.repository.full_name, branch: facts.repository.branch, task_folder: facts.task_folder, repository_public: open };
    const answer = ask ? await ask.call(this.deps.prompter, view, signal) : "later";
    if (signal?.aborted) return "wait";
    this.log("lifecycle.publish", `review_${answer}`, entry, { code: reason });
    if (answer === "decline") {
      this.forgetWords(key);
      this.deps.repository?.forget(entry.workspace_id, entry.task_id);
      await this.giveUp(done, "accepted", "publish_declined");
      return null;
    }
    const next: PublishReview = { run_ref: entry.run_ref ?? "", held_since: since, approved: answer === "approve", public_ok: answer === "approve" && open === true };
    if (answer !== "approve") return { held: next };
    // Stored before anything is pushed, so a passing failure after it doesn't ask the owner again.
    await this.put({ ...this.current(entry), publish_review: next });
    return this.publish({ ...entry, publish_review: next }, signal);
  }

  /** A stop that throws counts as unconfirmed (M2 on #458). */
  private async safeStop(handle: RunHandle): Promise<StopResult> {
    try {
      return (await handle.stop()) === "stopped" ? "stopped" : "unknown";
    } catch {
      return "unknown";
    }
  }

  /**
   * Holds an entry still recorded as running: its spend counts as the whole reservation, and it's released only once the
   * adapter confirms it stopped. Kept in memory if the record can't be saved, so this process starts nothing new.
   */
  private async holdOrphan(entry: RunEntry, outcome: string) {
    const key = keyOf(entry.workspace_id, entry.task_id);
    const current = this.state.entries[key];
    if (!current || current.phase !== "running") return;
    const ledger = settle(this.state.ledger, current.reservation, null, this.now());
    const next: RunsState = { ...this.state, ledger, entries: { ...this.state.entries, [key]: { ...current, phase: "held", outcome, reservation: null, after_stop: { kind: "release", reason: outcome }, updated_at: this.now() } } };
    try {
      await this.save(next);
    } catch {
      this.state = next;
    }
    this.log("lifecycle.run", "held", entry, { code: outcome });
  }

  /** Waits on the run, checking in at the fixed interval, and stops it on a local stop or anything a check-in finds. */
  private async supervise(entry: RunEntry, handle: RunHandle, signal: AbortSignal): Promise<TickOutcome> {
    const done = handle.done.then(
      (report) => ({ kind: "done" as const, report }),
      () => ({ kind: "done" as const, report: { status: "failed", spent_micro_usd: null } as RunReport }),
    );
    let lastContact = this.now();
    for (;;) {
      // Before every wait, and never a listener on a signal that already fired (M1 on #458).
      if (signal.aborted) return this.localStop(entry, handle);
      const wake = new AbortController();
      const onAbort = () => wake.abort();
      signal.addEventListener("abort", onAbort, { once: true });
      const checkIn = this.deps.clock.idle(this.checkInMs, wake.signal).then(() => ({ kind: "check_in" as const }));
      const next = await Promise.race([done, checkIn]);
      wake.abort();
      signal.removeEventListener("abort", onAbort);
      if (signal.aborted) return this.localStop(entry, handle);
      if (next.kind === "done") return this.ended(entry, handle, next.report);

      let detail: TaskDetail | null | typeof ABORTED;
      try {
        detail = await orAbort(this.read(entry.workspace_id, entry.task_id), signal);
      } catch (error) {
        if (error instanceof AuthorityEnded) {
          // Revoked in Podster: the run stops at this check-in, then the agent's key is retired.
          await this.stopFor(entry, handle, "revoked", { kind: "none" });
          throw error;
        }
        if (signal.aborted) return this.localStop(entry, handle);
        if (this.now() - lastContact > this.deps.poller.graceMs) {
          await this.stopFor(entry, handle, "offline_grace", { kind: "release", reason: "offline_grace" });
          return "idle";
        }
        this.log("lifecycle.check_in", "unreachable", entry);
        continue;
      }
      if (detail === ABORTED || signal.aborted) return this.localStop(entry, handle);
      lastContact = this.now();
      let verdict: Awaited<ReturnType<Lifecycle["checkIn"]>>;
      try {
        verdict = await this.gate.run(() => this.checkIn(entry, detail));
      } catch (error) {
        // Issue 1046: the check-in may read the room's rules, and that read may find the agent's authority ended: the run
        // stops first, as for the task's own read.
        if (error instanceof AuthorityEnded) {
          await this.stopFor(entry, handle, "revoked", { kind: "none" });
          throw error;
        }
        // Anything else that broke the check-in (a record that couldn't be saved, a grant that couldn't be read): the run
        // is never left going unsupervised. It stops, and the task is evaluated afresh.
        this.diagnose("lifecycle.check_in", entry, "check_in_failed", error);
        await this.stopFor(entry, handle, "check_in_failed", { kind: "reconsider" });
        return "idle";
      }
      if (verdict) {
        await this.stopFor(entry, handle, verdict.outcome, verdict.after);
        return "idle";
      }
      this.log("lifecycle.check_in", "ok", entry);
      // Issue 1046: a revision this run just passed a check-in under may now be confirmed applied.
      await this.confirmOwed(signal, entry.workspace_id);
    }
  }

  /**
   * What a check-in finds: null to go on, or why to stop and what follows. The task must still be accepted by this agent
   * with the inputs the run was decided on, and a fresh evaluation must give the same facts, and `run` for an unattended
   * decision.
   */
  private async checkIn(entry: RunEntry, detail: TaskDetail | null): Promise<{ outcome: string; after: After } | null> {
    const consumed = entry.consumed as NonNullable<RunEntry["consumed"]>;
    const task = detail?.task;
    if (!detail || !task) return { outcome: "not_readable", after: { kind: "none" } };
    if (task.status === "canceled") return { outcome: "canceled", after: { kind: "none" } };
    if (task.status !== "accepted" || task.assignee !== this.deps.poller.agentId) return { outcome: `task_${task.status}`, after: { kind: "reconsider" } };
    if (!detail.prompt || detail.prompt.hash !== consumed.input_hash) return { outcome: "inputs_changed", after: { kind: "reconsider" } };
    // Switched to no code since the run started (issue 974): a run with a checkout stops here, before anything is pushed,
    // and the task is evaluated afresh, when Podster's own answer runs it without the repository.
    if (task.no_code === true && consumed.repository_id !== null) return { outcome: "no_code_switched", after: { kind: "reconsider" } };
    // The read just made was answered as this agent, so its authority is fresh for this evaluation.
    const fresh = await this.evaluateFresh(detail, entry, true, consumed.reserved_micro_usd);
    // The task's specialist is no longer granted or available: the run stops and the task goes back, with no fallback.
    if (fresh.outcome === "refuse" && SPECIALIST_REFUSALS.has(fresh.reason)) return { outcome: fresh.reason, after: { kind: "release", reason: fresh.reason } };
    if (fresh.outcome === "refuse") return { outcome: `policy_${fresh.reason}`, after: { kind: "reconsider" } };
    if (consumed.mode === "unattended" && fresh.outcome !== "run") return { outcome: "policy_changed", after: { kind: "reconsider" } };
    // Under Auto (slice 6): a specialist the lead may delegate to that the room stopped granting, or this machine stopped
    // offering, stops the whole run, which refuses every later call, and the task goes back. One granted since is never
    // added mid-run: the run keeps the set it was decided on, so only that set is compared.
    let compared: Decision = fresh;
    const delegates = delegatesOfFactsKey(consumed.facts_key);
    if (delegates.length > 0 && fresh.facts) {
      const now = fresh.facts.specialist === AUTO ? (fresh.facts.delegates ?? []) : [];
      const lost = delegates.filter((d) => !now.includes(d));
      if (lost.length > 0) {
        const granted = task.granted_specialists ?? [];
        const reason = lost.some((d) => !granted.includes(d)) ? "specialist_revoked" : "specialist_unavailable";
        return { outcome: reason, after: { kind: "release", reason } };
      }
      compared = { ...fresh, facts: { ...fresh.facts, delegates } };
    }
    // Issue 1046: where room rules are involved, the run goes on while its decided facts fit inside the fresh ones, so a
    // narrowing it no longer fits stops it and a widening waits for the next run. Elsewhere, exactly as before.
    const freshRules = compared.facts?.room_rules?.revision ?? 0;
    const rulesInvolved = rulesRevisionOf(consumed.facts_key) > 0 || freshRules > 0;
    if (rulesInvolved ? !factsFit(consumed.facts_key, compared) : factsKey(compared) !== consumed.facts_key) return { outcome: "policy_changed", after: { kind: "reconsider" } };
    const key = keyOf(entry.workspace_id, entry.task_id);
    this.checkedUnder.set(key, Math.max(this.checkedUnder.get(key) ?? 0, freshRules));
    return null;
  }

  /** The owner's local stop: the run's process tree first, with no call to Podster, then the record on this machine. */
  private async localStop(entry: RunEntry, handle: RunHandle): Promise<TickOutcome> {
    const result = await this.safeStop(handle);
    this.log("lifecycle.stop", result === "stopped" ? "local_stop" : "local_stop_unknown", entry);
    // The release is owed to Podster and sent after a restart, once the stop is confirmed.
    await this.stopped(this.ranAs(entry, "stopped_locally", handle.gate?.()), result, null, "stopped_locally", { kind: "release", reason: "stopped_locally" }, false);
    return "stopped";
  }

  private async stopFor(entry: RunEntry, handle: RunHandle, outcome: string, after: After) {
    const result = await this.safeStop(handle);
    await this.stopped(this.ranAs(entry, outcome, handle.gate?.()), result, null, outcome, after);
  }

  /**
   * The entry with what its run did as a specialist (issue 749, slice 5): Runner's own outcome and the gate's counts, kept
   * for the submit or release that follows. A plain run's entry is unchanged.
   */
  private ranAs(entry: RunEntry, outcome: string, gate: GateCounts | null | undefined): RunEntry {
    // An explicit run's one entry, or an Auto run's delegations (slice 6); none for a plain run or a lead that delegated nothing.
    const runs = specialistRunsOf(entry.consumed?.facts_key, outcome, gate);
    // Issue 1029: the run's reference calls, IDs and codes only, kept with the run's record for `why`.
    const referenced = gate?.references && gate.references.length > 0 ? { ...entry, reference_calls: gate.references.map((r) => ({ ...r })) } : entry;
    // Issue 980 (ruling 104): the run's times, provider and model, and the gate's tallies, kept for the work log's observed part.
    const shape = entry.consumed ? runShapeOf(entry.consumed) : null;
    const read: RunEntry =
      typeof gate?.started_at === "number" && typeof gate.provider === "string" && typeof gate.model === "string" && shape
        ? { ...referenced, observed_run: { started_at: gate.started_at, ended_at: Math.max(gate.started_at, this.now()), provider: gate.provider, model: gate.model, egress: shape.network.length > 0, tools: (gate.tools ?? []).map((t) => ({ ...t })), refused: (gate.refused_calls ?? []).map((r) => ({ ...r })) } }
        : referenced;
    return runs === null || runs.length === 0 ? read : { ...read, specialist_run: null, specialist_runs: runs };
  }

  /** A run that ended by itself. A failure, a budget stop or a time-out is never a submission: it's released. */
  private async ended(entry: RunEntry, handle: RunHandle, report: RunReport): Promise<TickOutcome> {
    // Confirmed, not assumed: the tree is stopped before anything is released (R-24).
    const result = await this.safeStop(handle);
    const spent = typeof report.spent_micro_usd === "number" ? report.spent_micro_usd : null;
    if (report.status !== "succeeded") {
      // The most specific cause the adapter gave: the driver's own code, else Runner's stop reason.
      const cause = codeOf(report.stop_detail) ?? codeOf(report.stop_reason) ?? `run_${report.status}`;
      this.diagnose("lifecycle.run", entry, cause);
      await this.stopped(this.ranAs(entry, `run_${report.status}`, report.gate), result, spent, `run_${report.status}`, { kind: "release", reason: `run_${report.status}` }, true, cause);
      return "idle";
    }
    // Step 11: the result is evidence, checked again here, so an adapter that hands over a malformed one is caught, not
    // trusted. Only `completed` is work to submit; `blocked` is an answer whose reason the room is told; none or a
    // malformed one is released.
    const parsed = report.result ? parseRunResult(report.result) : null;
    if (parsed?.ok && parsed.value.status === "completed") {
      this.results.set(keyOf(entry.workspace_id, entry.task_id), { run_ref: entry.run_ref as string, result: parsed.value });
      const counts = scratchOf(report.scratch);
      if (counts) this.scratch.set(keyOf(entry.workspace_id, entry.task_id), { run_ref: entry.run_ref as string, counts });
      await this.stopped(this.ranAs(entry, "succeeded", report.gate), result, spent, "succeeded", { kind: "finish" });
    } else if (parsed?.ok && parsed.value.status === "blocked") {
      this.results.set(keyOf(entry.workspace_id, entry.task_id), { run_ref: entry.run_ref as string, result: parsed.value });
      await this.stopped(this.ranAs(entry, "run_blocked", report.gate), result, spent, "run_blocked", { kind: "blocked" });
    } else {
      const reason = !report.result ? "result_missing" : "result_invalid";
      const cause = parsed && !parsed.ok ? parsed.rule : reason;
      this.diagnose("lifecycle.run", entry, cause);
      await this.stopped(this.ranAs(entry, reason, report.gate), result, spent, reason, { kind: "release", reason }, true, cause);
    }
    return "idle";
  }

  /** Issue 1046: the owner's site answers as they read now; none when missing, unreadable or malformed. */
  private async siteAnswers(): Promise<SiteAnswer[]> {
    if (this.deps.siteAnswers === undefined) return [];
    return parseSiteAnswers(await readConfig(this.deps.siteAnswers))?.answers ?? [];
  }

  /** Issue 1046: the hosts allowed for this task only; for a running run, only those allowed before its decision. */
  private async taskHosts(entry: RunEntry): Promise<string[]> {
    const requests = (this.state.site_requests ?? []).filter((r) => r.workspace_id === entry.workspace_id && r.task_id === entry.task_id);
    if (requests.length === 0) return [];
    const before = entry.phase === "running" && entry.consumed ? entry.consumed.issued_at : undefined;
    return grantedHosts(requests, await this.siteAnswers(), entry.workspace_id, entry.task_id, before);
  }

  /**
   * Issue 980 (ruling 104): the run's egress, as its proxy decided, added to its observed record once its stop is
   * confirmed: hosts reached, hosts on the room's list refused, and a count of hosts off the list, never their names. A
   * run without listed hosts had no proxy and reached nothing. Anything unreadable leaves the record without hosts, and a
   * run with listed hosts then sends no observed part.
   */
  private async withEgress(entry: RunEntry): Promise<RunEntry> {
    const run = entry.observed_run;
    if (!run || !entry.run_ref || !entry.consumed) return entry;
    try {
      const shape = runShapeOf(entry.consumed);
      if (!shape) return entry;
      if (!run.egress) return { ...entry, observed_run: { ...run, hosts_reached: [], hosts_refused: [], hosts_not_listed: 0 } };
      const seen = this.deps.egressSeen?.(entry.run_ref) ?? null;
      if (!seen) return entry;
      return { ...entry, observed_run: { ...run, ...hostsFrom(seen, shape.network) } };
    } catch {
      return entry;
    }
  }

  /**
   * Issue 1046: files site requests for the hosts the run's proxy refused, once its stop is confirmed and before the task
   * is submitted or given up. Whatever goes wrong here is logged by code and never changes what follows the run.
   */
  private async fileSiteRequests(entry: RunEntry): Promise<void> {
    const run_ref = entry.run_ref;
    if (!run_ref || !this.deps.refusedHosts) return;
    try {
      const hosts = this.deps.refusedHosts(run_ref);
      if (hosts.length > 0) await this.siteRequests(entry, run_ref, hosts);
    } catch {
      this.log("lifecycle.site_request", "unknown", entry, { code: "site_request_unknown" });
    }
  }

  private async siteRequests(entry: RunEntry, run_id: string, hosts: string[]): Promise<void> {
    const skip = (code: string, count: number) => this.log("lifecycle.site_request", "not_asked", entry, { code, count });
    if (!isRunId(run_id)) return skip("run_id_invalid", hosts.length);
    // A pairing made before Runner named `request_runner_site`, or on a Podster with site requests off, files nothing.
    if (!(await this.deps.poller.granted()).has(SITE_REQUEST_CAPABILITY)) return skip("pair_again_for_site_requests", hosts.length);
    const parsed = parsePolicyConfig(await readConfig(this.deps.config), homeOf(this.deps));
    const local = parsed.ok ? parsed.value.rooms.find((r) => r.room_id === entry.workspace_id) : undefined;
    if (!local) return skip("room_not_configured", hosts.length);
    const answers = await this.siteAnswers();
    const now = this.now();
    const requests = this.state.site_requests ?? [];
    const plan = planSiteRequests({
      hosts,
      workspace_id: entry.workspace_id,
      task_id: entry.task_id,
      run_id,
      local: local.network,
      granted: grantedHosts(requests, answers, entry.workspace_id, entry.task_id),
      rules: this.state.room_rules?.[entry.workspace_id]?.stored?.rules ?? null,
      requests,
      answers,
      now,
    });
    for (const code of new Set(plan.skipped)) skip(code, plan.skipped.filter((c) => c === code).length);
    for (const item of plan.file) {
      // Stored with its key before it's first sent, so the request is counted, and never filed twice, whatever follows.
      const request: SiteRequest = { key: this.newId(), workspace_id: entry.workspace_id, task_id: entry.task_id, run_id, host: item.host, room_lists: item.room_lists, state: "filing", request_id: null, filed_at: now, expires_at: now + SITE_LIMITS.expiry_ms };
      await this.save({ ...this.state, site_requests: [...(this.state.site_requests ?? []), request] });
      const sent = await this.sendSiteRequest(entry, request);
      await this.save({ ...this.state, site_requests: (this.state.site_requests ?? []).map((r) => (r.key === request.key ? { ...r, ...sent } : r)) });
    }
  }

  /** One request, retried under its key while the outcome is unknown. Podster's refusal is final for it. */
  private async sendSiteRequest(entry: RunEntry, request: SiteRequest): Promise<Partial<SiteRequest>> {
    const wait = this.tickSignal ?? new AbortController().signal;
    const args = { workspace_id: request.workspace_id, task_id: request.task_id, run_id: request.run_id, host: request.host, room_lists: request.room_lists, idempotency_key: request.key };
    for (let attempt = 0; attempt < COMMAND_TRIES; attempt++) {
      if (wait.aborted) break;
      try {
        const answer = (await this.deps.poller.request(SITE_REQUEST_CAPABILITY, args)) as Record<string, unknown> | null;
        const id = answer?.request_id;
        const expires = answer?.expires_at;
        this.log("lifecycle.site_request", "filed", entry);
        return { state: "open", request_id: typeof id === "string" && /^srq_[0-9a-f]{32}$/.test(id) ? id : null, ...(typeof expires === "number" && Number.isSafeInteger(expires) && expires > 0 ? { expires_at: Math.min(expires, request.expires_at) } : {}) };
      } catch (error) {
        if (!(error instanceof GatewayError)) throw error;
        if (error.code === "site_request_declined") {
          this.log("lifecycle.site_request", "declined", entry, { status: error.status, code: "site_request_declined" });
          return { state: "declined" };
        }
        if (roomAccessEnded(error)) {
          // Removed from, or disconnected in, this one room: its fix is in the room, never a new pairing.
          this.log("lifecycle.site_request", "refused", entry, { status: error.status, code: "room_access_ended" });
          return { state: "refused" };
        }
        if (meaningOf(error) !== "transient") {
          this.log("lifecycle.site_request", "refused", entry, { status: error.status, code: "site_request_refused" });
          return { state: "refused" };
        }
        if (attempt + 1 < COMMAND_TRIES) await this.backoff(attempt, wait, error);
      }
    }
    this.log("lifecycle.site_request", "unknown", entry, { code: "site_request_unknown" });
    return { state: "unknown" };
  }

  /** Settles the run's reservation and records what follows: at once if the stop is confirmed, held if it isn't. */
  private async stopped(entry: RunEntry, result: StopResult, spent: number | null, outcome: string, after: After, act = true, code?: string) {
    const ledger = settle(this.state.ledger, entry.reservation, spent, this.now());
    this.state = { ...this.state, ledger };
    const settled: RunEntry = { ...entry, reservation: null, outcome };
    this.log("lifecycle.run", outcome, entry, { count: spent ?? undefined, ...(code ? { code } : {}) });
    if (result !== "stopped") {
      await this.put({ ...settled, phase: "held", after_stop: after });
      this.log("lifecycle.run", "held", entry, { code: outcome });
      return;
    }
    if (!act) {
      // Nothing more now: what follows waits for a restart, as a held run whose stop is already confirmed.
      await this.put({ ...settled, phase: "held", after_stop: after });
      return;
    }
    // Issue 1046: while the task is still this agent's, before it's submitted or given up.
    await this.fileSiteRequests(settled);
    await this.afterStop(await this.withEgress(settled), after);
  }

  private async afterStop(entry: RunEntry, after: After) {
    const base: RunEntry = { ...entry, after_stop: null, run_ref: entry.run_ref };
    if (after.kind === "finish") {
      // Step 10: a run in a room with a repository is published before it counts as finished.
      const published = await this.publish(base, this.tickSignal);
      if (published === "wait") {
        // A local stop: held as it was, for a restart.
        await this.put({ ...entry, phase: "held", after_stop: after });
        return;
      }
      if (published !== null && "held" in published) {
        // F-2: held for the owner's review, its stop confirmed and its folder kept; asked again after a wait.
        await this.put({ ...entry, phase: "held", after_stop: after, outcome: "publish_held", publish_review: published.held, retry_at: this.now() + ASK_AGAIN_MS });
        return;
      }
      if (published !== null && "wait" in published) {
        // Held, its stop already confirmed and its folder and commit kept, and tried again after a wait, for at most
        // an hour from its first failure; then released (the ruling on #462's held publications).
        const since = typeof entry.publish_since === "number" ? entry.publish_since : this.now();
        if (this.now() - since >= PUBLISH_RETRY_MS) {
          // The log names why it waited when the task couldn't be read; Podster is told `repo_publish_failed` either way.
          this.log("lifecycle.publish", "given_up", entry, { code: published.wait === "publish_task_unreadable" ? "publish_task_unreadable" : "repo_publish_failed" });
          this.deps.repository?.forget(entry.workspace_id, entry.task_id);
          await this.giveUp({ ...base, publish_since: null, publish_review: null, retry_at: null }, "accepted", "repo_publish_failed");
          return;
        }
        await this.put({ ...entry, phase: "held", after_stop: after, outcome: published.wait, publish_since: since, publish_review: this.current(entry).publish_review ?? null, retry_at: this.now() + WAIT_MS });
        return;
      }
      if (published === null) return;
      const consumed = entry.consumed;
      const pub = published.published;
      // Step 11: in a room with a repository, only a commit Runner itself pushed for these inputs can be submitted: this
      // run's own, or, when it changed nothing, the one it started from. Otherwise there is no work to submit.
      if (consumed?.repository_id && !(pub && pub.repository_id === consumed.repository_id && (published.outcome === "published" || pub.commit === consumed.base_commit))) {
        this.forgetWords(keyOf(entry.workspace_id, entry.task_id));
        this.log("lifecycle.submit", "nothing_to_submit", entry, { code: "run_no_changes" });
        await this.giveUp({ ...base, publish_since: null, publish_review: null, retry_at: null, published: pub }, "accepted", "run_no_changes");
        return;
      }
      // Issue 980 (ruling 104): the paths this run's own commit changed, for the observed part.
      const observed_run = base.observed_run && published.changed_paths ? { ...base.observed_run, files_changed: published.changed_paths } : (base.observed_run ?? null);
      await this.put({ ...base, phase: "finished", publish_since: null, publish_review: null, retry_at: null, ran_hash: consumed?.input_hash ?? null, published: pub, outcome: published.outcome === "succeeded" ? entry.outcome : published.outcome, submission: owedSubmission(), observed_run });
    }
    else if (after.kind === "release") {
      this.forgetWords(keyOf(entry.workspace_id, entry.task_id));
      if (entry.consumed?.repository_id) this.deps.repository?.forget(entry.workspace_id, entry.task_id);
      await this.giveUp(base, "accepted", after.reason);
    }
    else if (after.kind === "start_failed") {
      // Nothing ran: the room is told why in Runner's fixed words, then the task is released as before.
      const key = keyOf(entry.workspace_id, entry.task_id);
      this.forgetWords(key);
      if (entry.consumed?.repository_id) this.deps.repository?.forget(entry.workspace_id, entry.task_id);
      if (!entry.consumed) {
        await this.giveUp(base, "accepted", "run_failed");
        return;
      }
      await this.put({ ...base, phase: "reporting", retry_at: null, report: { ...owedReport(), sharing: "withheld", start_failed: after.code } });
    }
    else if (after.kind === "blocked") {
      // Nothing is published for a blocked run; its reason is owed to the room, and its inputs recorded.
      const key = keyOf(entry.workspace_id, entry.task_id);
      this.titles.delete(key);
      if (entry.consumed?.repository_id) this.deps.repository?.forget(entry.workspace_id, entry.task_id);
      const consumed = entry.consumed;
      if (!consumed) {
        this.forgetWords(key);
        await this.giveUp(base, "accepted", "run_blocked");
        return;
      }
      await this.put({ ...base, phase: "reporting", retry_at: null, report: owedReport(), blocked: { input_hash: consumed.input_hash, facts_hash: await factsHash(consumed.facts_key) } });
    }
    else if (after.kind === "reconsider") await this.put({ ...base, phase: "done", marker: "" });
    else await this.put({ ...base, phase: "done" });
  }

  /** Drops what is held in memory for a task's run: its result and its title. */
  private forgetWords(key: string): void {
    this.results.delete(key);
    this.titles.delete(key);
    this.ideasShown.delete(key);
    this.workLogsShown.delete(key);
    this.submitsSent.delete(key);
    this.replayPasses.delete(key);
  }

  /** The entry as it stands in the record, which a step of the submission may have just saved. */
  private current(entry: RunEntry): RunEntry {
    return this.state.entries[keyOf(entry.workspace_id, entry.task_id)] ?? entry;
  }

  /**
   * Step 11: an owed submission. What it says of the work comes from Runner's records, bound to the run's decision; a
   * fresh read must show the task as the run left it; the agent's words go only where sharing is allowed or the owner
   * approved them; then `submit_task`, with a key stored first.
   */
  private async submit(entry: RunEntry, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;
    const key = keyOf(entry.workspace_id, entry.task_id);
    const agent = this.deps.poller.agentId;
    const consumed = entry.consumed;
    const release = async (reason: string) => {
      this.forgetWords(key);
      this.log("lifecycle.submit", "refused", entry, { code: reason });
      await this.giveUp({ ...this.current(entry), submission: null, retry_at: null }, "accepted", reason);
    };
    const notSubmitted = async (why: string) => {
      this.forgetWords(key);
      this.log("lifecycle.submit", "not_submitted", entry, { code: `submit_${why}` });
      // Read and evaluated afresh at its next turn.
      await this.put({ ...this.current(entry), phase: "done", marker: "", outcome: `submit_${why}`, submission: null, retry_at: null });
    };
    if (!consumed) return release("result_record_invalid");
    // The pull request and commit are what Runner pushed and checked for this run's repository and branch (step 10).
    let pr: NotePullRequest | null = null;
    if (consumed.repository_id !== null) {
      const scope = repositoryOf(consumed);
      const pub = entry.published;
      if (!scope || !pub || pub.repository_id !== consumed.repository_id || pub.branch !== scope.repository.branch) return release("result_record_invalid");
      pr = { full_name: scope.repository.full_name, number: pub.pr_number, branch: pub.branch, commit: pub.commit };
    }

    const detail = await this.read(entry.workspace_id, entry.task_id);
    if (signal.aborted) return;
    const task = detail?.task;
    if (task && entry.submission?.key && task.status === "submitted" && task.assignee === agent && entry.expected_version !== null && task.version > entry.expected_version) {
      // An earlier send went through and its answer was lost: only this agent can have submitted it. The submission number
      // comes from Podster's answer to that send, asked for again under its key, never from this read (review L1 on PR 1077).
      const replayed = await this.lostSubmissionNo(entry, signal);
      if (signal.aborted) return;
      if (replayed === "unknown") {
        this.log("lifecycle.submit", "unknown", entry);
        return;
      }
      return this.submitted(entry, signal, replayed);
    }
    if (!detail || !task) return notSubmitted("not_readable");
    if (task.assignee !== agent || task.status !== "accepted") return notSubmitted(`task_${task.status}`);
    if (task.version !== entry.expected_version) return notSubmitted("version_changed");
    if (detail.prompt?.hash !== consumed.input_hash) return notSubmitted("inputs_changed");

    let sub = this.current(entry).submission as Submission;
    if (sub.sharing === "pending") {
      const share = await this.sharingAllowed(entry.workspace_id, consumed);
      sub = { ...sub, sharing: share ? "share" : "review", held_since: share ? null : this.now() };
      await this.put({ ...this.current(entry), submission: sub });
    }
    const kept = this.results.get(key);
    const result = kept && kept.run_ref === entry.run_ref ? kept.result : null;
    const cleaned = result ? cleanResult(result, this.paths) : null;
    if (sub.sharing === "review" && cleaned?.ok && this.now() - (sub.held_since ?? this.now()) >= REVIEW_HOLD_MS) {
      // Held past its limit with no answer: submitted with Runner's fixed note only, never the agent's words.
      sub = { ...sub, sharing: "withheld" };
      await this.put({ ...this.current(entry), submission: sub });
      this.log("lifecycle.review", "withheld", entry, { code: "review_hold_expired" });
    }
    if (sub.sharing === "review" && cleaned?.ok) {
      await this.tellHeld(entry);
      const review = this.deps.prompter.review;
      // Issue 952: the idea Runner would file, shown with the words, so the owner's one answer covers both.
      let proposed = result?.idea && (await this.ideasAllowed(entry.workspace_id, consumed)) ? cleanIdea(result.idea, this.paths) : null;
      // One too long to review whole is dropped, never shown or sent, and the words are offered as they'd be without it.
      if (proposed?.ok && !ideaFitsReview(proposed.idea)) {
        if (this.ideasShown.get(key) !== `dropped:${entry.run_ref}`) this.log("lifecycle.idea", "not_filed", entry, { code: "idea_too_long" });
        proposed = null;
        this.ideasShown.set(key, `dropped:${entry.run_ref}`);
      } else if (proposed?.ok) this.ideasShown.set(key, entry.run_ref as string);
      else this.ideasShown.delete(key);
      // Issue 980: the work log Runner would attach, shown with the words, so the owner's one answer covers it too.
      const logOn = await this.workLogAllowed(entry.workspace_id, consumed);
      const drafted = result?.work_log && logOn ? cleanWorkLog(result.work_log, this.paths) : null;
      // Ruling 104: Runner's observed part, shown as it would be sent and never edited here; it goes with the log or alone.
      const observed = logOn && (!result?.work_log || drafted?.ok) ? this.observedPartOf(this.current(entry)) : null;
      if (drafted?.ok || observed) this.workLogsShown.set(key, entry.run_ref as string);
      else this.workLogsShown.delete(key);
      const answer = review
        ? await review.call(
            this.deps.prompter,
            { workspace_id: entry.workspace_id, task_id: entry.task_id, pull_request: pr, summary: cleaned.summary, files: cleaned.files, redactions: cleaned.redactions, ...(proposed?.ok ? { idea: proposed.idea } : {}), ...(drafted?.ok ? { work_log: drafted.log } : {}), ...(observed ? { observed } : {}) },
            signal,
          )
        : "later";
      if (signal.aborted) return;
      this.log("lifecycle.review", answer, entry);
      if (answer === "later") {
        await this.put({ ...this.current(entry), retry_at: this.now() + ASK_AGAIN_MS });
        return;
      }
      sub = { ...(this.current(entry).submission as Submission), sharing: answer === "approve" ? "approved" : "withheld" };
      await this.put({ ...this.current(entry), submission: sub });
    }
    const words: NoteWords = !result || !cleaned ? { kind: "lost" } : !cleaned.ok ? { kind: "secret_hidden" } : sub.sharing === "share" || sub.sharing === "approved" ? { kind: "shared", ...cleaned } : { kind: "withheld" };
    // The deliverable the run was decided on (issue 977), from its consumed facts: only codes, in Runner's own labels.
    const deliverable = deliverableOfFactsKey(consumed.facts_key);
    const note = composeNote({ task_id: entry.task_id, pull_request: pr, words, unlinked: pr === null && this.current(entry).unlinked === true, no_code: pr === null && this.current(entry).no_code === true, ...(deliverable.length > 0 ? { deliverable } : {}) });
    const noteHash = await sha256Hex(new TextEncoder().encode(note));
    if (sub.key === null || sub.note_hash !== noteHash) {
      // Stored before it's first sent. A different note gets a new key, so a replay never carries another body.
      sub = { ...sub, key: this.newId(), note_hash: noteHash };
      await this.put({ ...this.current(entry), submission: sub });
    }
    const args: Record<string, unknown> = { workspace_id: entry.workspace_id, task_id: entry.task_id, version: task.version, note, idempotency_key: sub.key };
    // The run's record as a specialist (slice 5), fixed since the run ended, so a replay under the same key sends it again.
    const ran = recordOf(this.current(entry));
    if (ran) args.specialists = ran;
    if (pr) Object.assign(args, { commit_sha: pr.commit, pr_number: pr.number, artifacts: [{ uri: pullRequestUrl(pr.full_name, pr.number), label: "Pull request" }] });
    if (entry.run_ref) this.submitsSent.set(key, { run_ref: entry.run_ref, args });
    for (let attempt = 0; attempt < COMMAND_TRIES; attempt++) {
      try {
        const answer = (await this.deps.poller.request("submit_task", args)) as Record<string, unknown> | null;
        if (answer?.status === "submitted") return this.submitted(entry, signal, submissionNumber(answer.submission_no));
        return notSubmitted("unexpected");
      } catch (error) {
        if (!(error instanceof GatewayError)) throw error;
        if (meaningOf(error) === "refused" && !SUBMIT_AGAIN.has(error.code)) {
          this.log("lifecycle.submit", "refused", entry, { status: error.status, code: error.code });
          this.diagnose("lifecycle.submit", entry, error.code, error);
          // The task changed under it: read afresh. Anything else the server refused can't be submitted as it is.
          if (error.code === "version_conflict") return notSubmitted("version_conflict");
          // A run with no pull request (a room the owner's policy names no repository for, or one Podster said wasn't
          // linked) submits only the version, a note in its bounds and a key, which Podster refuses as `invalid_argument`
          // only for a task that needs a commit: one linked to the room's repository. The work was done without it, so it
          // can't be submitted; released under its own code, and Podster is asked afresh if it's offered again (E10,
          // 2026-12-02). A safety net: `repositoryNotInPolicy` stops most such runs before they start.
          if (error.code === "invalid_argument" && pr === null) {
            await this.put({ ...this.current(entry), unlinked: null });
            return release("submit_task_linked");
          }
          return release(`submit_${error.code}`);
        }
        if (attempt + 1 < COMMAND_TRIES) await this.backoff(attempt, signal, error);
        if (signal.aborted) return;
      }
    }
    // Unknown: it may have gone through. Only the same key is sent for this note, at a later pass.
    this.log("lifecycle.submit", "unknown", entry);
  }

  /**
   * A blocked run's report: a fresh read must show the task as the run left it, or nothing is sent; the agent's reason goes
   * only where sharing is allowed or the owner approved it; then `send_message`, with a key stored first and bound to the
   * note. Once it's posted, or the server refused it, a change request's task is kept and a first run's released.
   */
  private async report(entry: RunEntry, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;
    const key = keyOf(entry.workspace_id, entry.task_id);
    const agent = this.deps.poller.agentId;
    const consumed = entry.consumed as NonNullable<RunEntry["consumed"]>;
    const code = entry.report?.start_failed ? "run_failed" : "run_blocked";
    const logged = (posted: boolean, status?: number) => this.log("lifecycle.blocked", posted ? "reason_posted" : "reason_not_posted", entry, { code, ...(status === undefined ? {} : { status }) });
    const detail = await this.read(entry.workspace_id, entry.task_id);
    if (signal.aborted) return;
    const task = detail?.task;
    if (!detail || !task || task.assignee !== agent || task.status !== "accepted" || task.version !== entry.expected_version || detail.prompt?.hash !== consumed.input_hash) {
      // The task moved on since the run: a reason about other inputs isn't sent, and the task is read afresh.
      this.forgetWords(key);
      logged(false);
      await this.put({ ...this.current(entry), phase: "done", marker: "", outcome: task ? `blocked_task_${task.status}` : "blocked_not_readable", report: null, retry_at: null });
      return;
    }
    let rep = this.current(entry).report as BlockedReport;
    const save = async (next: BlockedReport) => {
      rep = next;
      await this.put({ ...this.current(entry), report: next });
    };
    // From the task as it stands: a run that answered a change request keeps the task (ruling 2). A run that never
    // started answered nothing, so its task is released as before.
    if (rep.keep === null) await save({ ...rep, keep: !rep.start_failed && detail.prompt.shape.change_request_event_id !== null });
    if (rep.sharing === "pending") {
      const share = await this.sharingAllowed(entry.workspace_id, consumed);
      await save({ ...rep, sharing: share ? "share" : "review", held_since: share ? null : this.now() });
    }
    const kept = this.results.get(key);
    const result = kept && kept.run_ref === entry.run_ref ? kept.result : null;
    const cleaned = result ? cleanResult(result, this.paths) : null;
    if (rep.sharing === "review" && cleaned?.ok && this.now() - (rep.held_since ?? this.now()) >= REVIEW_HOLD_MS) {
      await save({ ...rep, sharing: "withheld" });
      this.log("lifecycle.review", "withheld", entry, { code: "review_hold_expired" });
    }
    if (rep.sharing === "review" && cleaned?.ok) {
      const review = this.deps.prompter.review;
      const answer = review ? await review.call(this.deps.prompter, { workspace_id: entry.workspace_id, task_id: entry.task_id, pull_request: null, summary: cleaned.summary, files: cleaned.files, redactions: cleaned.redactions, blocked: true }, signal) : "later";
      if (signal.aborted) return;
      this.log("lifecycle.review", answer, entry, { code: "run_blocked" });
      if (answer === "later") {
        await this.put({ ...this.current(entry), retry_at: this.now() + ASK_AGAIN_MS });
        return;
      }
      await save({ ...rep, sharing: answer === "approve" ? "approved" : "withheld" });
    }
    const words: NoteWords = rep.start_failed ? { kind: "withheld" } : !result || !cleaned ? { kind: "lost" } : !cleaned.ok ? { kind: "secret_hidden" } : rep.sharing === "share" || rep.sharing === "approved" ? { kind: "shared", ...cleaned } : { kind: "withheld" };
    const compose = async (k: string) => composeBlockedNote({ task_id: entry.task_id, keep: rep.keep === true, words, start_failed: !!rep.start_failed, reference: await referenceOf(k) });
    let note = rep.key === null ? "" : await compose(rep.key);
    if (rep.key !== null && rep.note_hash !== (await sha256Hex(new TextEncoder().encode(note)))) {
      // A note was stored and may have been sent, but its body can't be made again (the words went with a restart). It
      // is never followed by a second, contradicting one: the thread is read for its reference first.
      const scans = (rep.scans ?? 0) + 1;
      const landed = scans > MAX_NOTE_SCANS ? false : await this.noteLanded(entry, await referenceOf(rep.key));
      if (landed === "unknown") {
        // The thread couldn't be read: tried again after a wait that doubles, from 5 minutes up to an hour.
        await save({ ...rep, scans });
        await this.put({ ...this.current(entry), retry_at: this.now() + Math.min(SCAN_FIRST_WAIT_MS * 2 ** (scans - 1), SCAN_LONGEST_WAIT_MS) });
        this.log("lifecycle.blocked", "unknown", entry, { code: "note_scan_unknown", count: scans });
        return;
      }
      if (scans > MAX_NOTE_SCANS) {
        // Past its scans, a small chance of a second note is taken over a task left stuck: the fixed note goes once.
        this.log("lifecycle.blocked", "scan_given_up", entry, { code: "note_scan_exhausted", count: MAX_NOTE_SCANS });
      }
      if (landed) {
        this.forgetWords(key);
        logged(true);
        await this.finishReport(entry, rep, code, task.version);
        return;
      }
      await save({ ...rep, key: null, note_hash: null, scans: 0 });
    }
    if (rep.key === null) {
      const fresh = this.newId();
      note = await compose(fresh);
      await save({ ...rep, key: fresh, note_hash: await sha256Hex(new TextEncoder().encode(note)) });
    }
    let posted = false;
    let refused: number | undefined;
    for (let attempt = 0; attempt < COMMAND_TRIES; attempt++) {
      try {
        await this.deps.poller.request("send_message", { workspace_id: entry.workspace_id, task_id: entry.task_id, body: note, idempotency_key: rep.key });
        posted = true;
        break;
      } catch (error) {
        if (!(error instanceof GatewayError)) throw error;
        if (meaningOf(error) === "refused") {
          // The server won't take it as it is: the task goes on without it, and the log says so.
          refused = error.status;
          break;
        }
        if (attempt + 1 < COMMAND_TRIES) await this.backoff(attempt, signal, error);
        if (signal.aborted) return;
      }
    }
    if (!posted && refused === undefined) {
      // Unknown: it may have gone through. Only the same key is sent for this note, at a later pass.
      this.log("lifecycle.blocked", "unknown", entry, { code });
      return;
    }
    this.forgetWords(key);
    logged(posted, refused);
    await this.finishReport(entry, rep, code, task.version);
  }

  /** After the report: a change request's task is kept; any other is released. */
  private async finishReport(entry: RunEntry, rep: BlockedReport, code: string, version: number) {
    const done = { ...this.current(entry), report: null, retry_at: null };
    if (rep.keep) await this.put({ ...done, phase: "done", outcome: code });
    else await this.giveUp(done, "accepted", code, version);
  }

  /**
   * Whether a note with this reference is on the task's thread, sent by this agent: true, false, or `unknown` when the
   * thread can't be read now. Pages are read to the end, at most `NOTE_PAGES` of them; bodies are only searched for the
   * fixed-shape reference, never read for meaning.
   */
  private async noteLanded(entry: RunEntry, reference: string): Promise<boolean | "unknown"> {
    const agent = this.deps.poller.agentId;
    let after: string | null = null;
    for (let page = 0; page < NOTE_PAGES; page++) {
      let answer: { messages?: unknown } | null;
      try {
        answer = (await this.deps.poller.request("list_messages", { workspace_id: entry.workspace_id, task_id: entry.task_id, ...(after ? { after } : {}) })) as { messages?: unknown } | null;
      } catch (error) {
        if (!(error instanceof GatewayError)) throw error;
        return "unknown";
      }
      const messages = Array.isArray(answer?.messages) ? (answer.messages as Record<string, unknown>[]) : [];
      for (const m of messages) {
        const from = m && typeof m === "object" ? (m.from as Record<string, unknown> | null) : null;
        if (from?.id === agent && typeof m.body === "string" && m.body.includes(reference)) return true;
      }
      const last = messages.at(-1)?.id;
      if (messages.length < 50 || typeof last !== "string") return false;
      after = last;
    }
    return "unknown";
  }

  /**
   * The submission number of a send whose answer was lost, from Podster's own answer to it: the same request under the same
   * key, which Podster answers as it answered the first (its idempotency record), once a pass. Only asked when a work log
   * waits on the number. `undefined` when it can't be known: Runner restarted, so the request and the log are gone;
   * Podster refused it (its record of the key is gone, or `idempotency_mismatch`); or it couldn't be reached on
   * `REPLAY_PASSES` passes. The log is then not attached, and the submission stands. `unknown` when Podster couldn't be
   * reached or limited the rate, on fewer passes than that: the next pass asks again.
   */
  private async lostSubmissionNo(entry: RunEntry, signal: AbortSignal): Promise<number | undefined | "unknown"> {
    const key = keyOf(entry.workspace_id, entry.task_id);
    const kept = this.results.get(key);
    if (!entry.run_ref || !kept || kept.run_ref !== entry.run_ref || !kept.result.work_log) return undefined;
    const sent = this.submitsSent.get(key);
    if (!sent || sent.run_ref !== entry.run_ref || sent.args.idempotency_key !== entry.submission?.key) return undefined;
    if (signal.aborted) return "unknown";
    try {
      const answer = (await this.deps.poller.request("submit_task", sent.args)) as Record<string, unknown> | null;
      return answer?.status === "submitted" ? submissionNumber(answer.submission_no) : undefined;
    } catch (error) {
      if (!(error instanceof GatewayError)) throw error;
      if (meaningOf(error) === "refused") {
        this.log("lifecycle.submit", "replay_refused", entry, { status: error.status, code: error.code });
        return undefined;
      }
      // Unreachable, a server failure or a rate limit: asked again at the next pass, up to the bound.
      const passes = (this.replayPasses.get(key) ?? 0) + 1;
      this.replayPasses.set(key, passes);
      return passes >= REPLAY_PASSES ? undefined : "unknown";
    }
  }

  private async submitted(entry: RunEntry, signal?: AbortSignal, submissionNo?: number) {
    const key = keyOf(entry.workspace_id, entry.task_id);
    // Issue 952: the run's idea and whether the owner was shown it, taken before the words are forgotten.
    const kept = this.results.get(key);
    const idea = kept && kept.run_ref === entry.run_ref ? (kept.result.idea ?? null) : null;
    const shown = !!entry.run_ref && this.ideasShown.get(key) === entry.run_ref;
    // Dropped at the review as too long to show: already logged, and never sent.
    const dropped = !!entry.run_ref && this.ideasShown.get(key) === `dropped:${entry.run_ref}`;
    // Issue 980: the run's work log and whether the owner was shown it, taken before the words are forgotten.
    const workLog = kept && kept.run_ref === entry.run_ref ? (kept.result.work_log ?? null) : null;
    const workLogShown = !!entry.run_ref && this.workLogsShown.get(key) === entry.run_ref;
    this.forgetWords(key);
    const current = this.current(entry);
    await this.put({ ...current, outcome: "submitted", retry_at: null, submission: { ...(current.submission as Submission), state: "submitted" } });
    this.log("lifecycle.submit", "submitted", entry);
    if (idea && !dropped) {
      // After the submission is recorded nothing about the idea may reach the tick: anything thrown is logged by IDs only.
      try {
        await this.fileIdea(current, idea, shown, signal);
      } catch {
        this.log("lifecycle.idea", "unknown", current);
      }
    }
    // Ruling 104: Runner's observed part goes with the agent's lists, or alone where the agent wrote none.
    const observed = this.observedPartOf(current);
    if (!workLog && !observed) return;
    // The same for the work log: it never fails, retries or changes the submission it's attached to.
    try {
      await this.attachWorkLog(current, workLog, observed, workLogShown, submissionNo, signal);
    } catch {
      this.log("lifecycle.work_log", "unknown", current);
    }
  }

  /**
   * Issue 980 (W5; the owner's Q2): attaches the run's work log to its submission, after the submission went through,
   * under the room's output rule: only where the words were shared, by the room's rule or the owner's yes to a review that
   * showed the log. Podster holds it as a draft for the person who controls the agent; Runner never shares it. Podster's
   * refusal is logged by its code and never touches the submission; an unknown outcome is tried again under the same key,
   * derived from the run, and then left.
   */
  private async attachWorkLog(entry: RunEntry, log: RunWorkLog | null, observed: ObservedPart | null, shown: boolean, submissionNo: number | undefined, signal: AbortSignal | undefined): Promise<void> {
    const notAttached = (code: string) => this.log("lifecycle.work_log", "not_attached", entry, { code });
    const consumed = entry.consumed;
    if (!consumed || !entry.run_ref) return notAttached("work_log_record_invalid");
    // Podster's answer to this run's own send didn't name its submission, or was lost and can't be asked for again.
    if (submissionNo === undefined) return notAttached("work_log_submission_unknown");
    if (!(await this.workLogAllowed(entry.workspace_id, consumed))) return notAttached("work_log_policy_off");
    const sharing = (entry.submission as Submission | null)?.sharing;
    if (!(sharing === "share" || (sharing === "approved" && shown))) return notAttached("work_log_words_withheld");
    // Issue 1046: words shared by the room's rule, not by the owner's yes, go only while the room's rules still allow it.
    if (sharing === "share" && (await this.rulesHoldNow(entry.workspace_id, entry.task_id))) return notAttached("work_log_review_required");
    const cleaned = log ? cleanWorkLog(log, this.paths) : null;
    if (cleaned && !cleaned.ok) return notAttached(cleaned.reason);
    // A pairing made before Runner named `attach_work_log` doesn't hold it, and calling it would read as an authority error.
    if (!(await this.deps.poller.granted()).has("attach_work_log")) return notAttached("pair_again_for_work_log");
    // Ruling 104: the observed part is Runner's own record, built again from it now, never from the agent's words; the room
    // takes it only through this pairing, proven in Rust.
    const lists = { workspace_id: entry.workspace_id, task_id: entry.task_id, submission_no: String(submissionNo), ...(cleaned?.ok ? cleaned.log : {}) };
    let args: Record<string, unknown> = { ...lists, ...(observed ? { observed } : {}), idempotency_key: `work-log-${entry.run_ref}` };
    // Ruling 104 (review of PR 1233): once only, an `invalid_argument` on a log carrying the observed part is taken as the
    // part refused (a clock past the tolerance, a commit that isn't the submission's), and the agent's own lists are sent
    // again without it, under their own key, so they aren't lost. Never for any other refusal, and never a second time.
    let withoutObserved = !observed || !cleaned?.ok;
    const wait = signal ?? new AbortController().signal;
    for (let attempt = 0; attempt < COMMAND_TRIES; attempt++) {
      if (wait.aborted) return;
      try {
        await this.deps.poller.request("attach_work_log", args);
        this.log("lifecycle.work_log", "attached", entry);
        return;
      } catch (error) {
        // Not Podster's answer (a revocation the poller met, or something unexpected): logged as unknown by the caller.
        if (!(error instanceof GatewayError)) throw error;
        if (meaningOf(error) !== "transient") {
          // Podster decides: no person linked on the credential, the submission reviewed or replaced, a secret it still sees.
          this.log("lifecycle.work_log", "refused", entry, { status: error.status, code: error.code });
          if (withoutObserved || error.code !== "invalid_argument") return;
          withoutObserved = true;
          args = { ...lists, idempotency_key: `work-log-${entry.run_ref}-lists` };
          attempt = -1;
          continue;
        }
        if (attempt + 1 < COMMAND_TRIES) await this.backoff(attempt, wait, error);
      }
    }
    this.log("lifecycle.work_log", "unknown", entry);
  }

  /**
   * Ruling 104: the observed part for the entry's last run, from Runner's own record and what it pushed for this run's
   * repository (none for a no-code or unlinked task), or null when there is no record or it can't make one.
   */
  private observedPartOf(entry: RunEntry): ObservedPart | null {
    const run = entry.observed_run;
    if (!run || !entry.consumed) return null;
    const consumed = entry.consumed;
    const pub = entry.published;
    if (consumed.repository_id !== null && !(pub && pub.repository_id === consumed.repository_id)) return null;
    return draftObserved(run, consumed.repository_id !== null && pub ? { branch: pub.branch, commit: pub.commit } : null);
  }

  /** Issue 980: whether the run was decided with the room's work log on, and the owner's policy still says so now. */
  private async workLogAllowed(workspace_id: string, consumed: NonNullable<RunEntry["consumed"]>): Promise<boolean> {
    if (!workLogOf(consumed)) return false;
    const parsed = parsePolicyConfig(await readConfig(this.deps.config), homeOf(this.deps));
    return parsed.ok && parsed.value.owner_org === this.ownerOrg && parsed.value.rooms.some((r) => r.room_id === workspace_id && r.work_log);
  }

  /**
   * Issue 952 (ruling 84): files the run's idea to the room's Ideas inbox, after its submission went through, under the
   * room's output rule: only where the words were shared, by the room's rule or the owner's yes to a review that showed
   * the idea. Podster's refusal is logged by its code and never touches the submission; an unknown outcome is tried again
   * under the same key, derived from the run, and then left.
   */
  private async fileIdea(entry: RunEntry, idea: RunIdea, shown: boolean, signal: AbortSignal | undefined): Promise<void> {
    const notFiled = (code: string) => this.log("lifecycle.idea", "not_filed", entry, { code });
    const consumed = entry.consumed;
    if (!consumed || !entry.run_ref) return notFiled("idea_record_invalid");
    if (!(await this.ideasAllowed(entry.workspace_id, consumed))) return notFiled("idea_policy_off");
    const sharing = (entry.submission as Submission | null)?.sharing;
    if (!(sharing === "share" || (sharing === "approved" && shown))) return notFiled("idea_words_withheld");
    // Issue 1046: as for the work log, the room's rules as they stand now.
    if (sharing === "share" && (await this.rulesHoldNow(entry.workspace_id, entry.task_id))) return notFiled("idea_review_required");
    const cleaned = cleanIdea(idea, this.paths);
    if (!cleaned.ok) return notFiled(cleaned.reason);
    // A pairing made before Runner named `submit_idea` doesn't hold it, and calling it would read as an authority error.
    if (!(await this.deps.poller.granted()).has("submit_idea")) return notFiled("pair_again_for_ideas");
    const args = { workspace_id: entry.workspace_id, title: cleaned.idea.title, description: cleaned.idea.description, idempotency_key: `idea-${entry.run_ref}` };
    const wait = signal ?? new AbortController().signal;
    for (let attempt = 0; attempt < COMMAND_TRIES; attempt++) {
      if (wait.aborted) return;
      try {
        await this.deps.poller.request("submit_idea", args);
        this.log("lifecycle.idea", "filed", entry);
        return;
      } catch (error) {
        // Not Podster's answer (a revocation the poller met, or something unexpected): logged as unknown by the caller.
        if (!(error instanceof GatewayError)) throw error;
        if (meaningOf(error) !== "transient") {
          // Podster decides: Ideas or agent ideas off, this agent's role, its month's allowance, the room's caps.
          this.log("lifecycle.idea", "refused", entry, { status: error.status, code: error.code });
          return;
        }
        if (attempt + 1 < COMMAND_TRIES) await this.backoff(attempt, wait, error);
      }
    }
    this.log("lifecycle.idea", "unknown", entry);
  }

  /** Issue 952: whether the run was decided with the room's `ideas` on, and the owner's policy still says so now. */
  private async ideasAllowed(workspace_id: string, consumed: NonNullable<RunEntry["consumed"]>): Promise<boolean> {
    if (!ideasOf(consumed)) return false;
    const parsed = parsePolicyConfig(await readConfig(this.deps.config), homeOf(this.deps));
    return parsed.ok && parsed.value.owner_org === this.ownerOrg && parsed.value.rooms.some((r) => r.room_id === workspace_id && r.ideas);
  }

  /**
   * Issue 1046: whether the room's rules as they stand now hold its words for review: they ask for it, can't be applied,
   * or a newer revision the latest task read named can't be read yet. With `task`, the task is read afresh first, so a
   * revision set since the submission counts; a read that fails holds.
   */
  private async rulesHoldNow(workspace_id: string, task?: string): Promise<boolean> {
    if (task !== undefined && (await this.read(workspace_id, task)) === null) return true;
    const rules = await this.rulesFor(workspace_id, this.latestRevision.has(workspace_id) ? (this.latestRevision.get(workspace_id) as number | null) : 0);
    return rules.kind === "wait" || rules.kind === "unsupported" || (rules.kind === "rules" && rules.rules.outputs_review);
  }

  /** Whether the agent's words may go without the owner's review: the run's facts and the room's policy now both say so. */
  private async sharingAllowed(workspace_id: string, consumed: NonNullable<RunEntry["consumed"]>): Promise<boolean> {
    if (outputsOf(consumed) !== "share") return false;
    const parsed = parsePolicyConfig(await readConfig(this.deps.config), homeOf(this.deps));
    if (!(parsed.ok && parsed.value.owner_org === this.ownerOrg && parsed.value.rooms.some((r) => r.room_id === workspace_id && r.outputs === "share"))) return false;
    // Issue 1046: the room's rules as they stand, read first if the latest task read named a newer revision. Rules that ask
    // for review, can't be applied or can't be read yet hold the words and the push.
    if (await this.rulesHoldNow(workspace_id)) return false;
    // A public room's acknowledgement must still count now, not only when the run was decided (2026-11-27).
    if (visibilityOf(consumed) === "private") return true;
    return sharedPublicRooms(await this.readShares(), this.deps.sightings ? await readConfig(() => this.deps.sightings?.read()) : null, this.now()).includes(workspace_id);
  }

  private async readShares(): Promise<unknown> {
    return this.deps.publicShare === undefined ? null : readConfig(this.deps.publicShare);
  }

  /**
   * Records what this task's provenance says of its room's visibility, and answers the public rooms whose words may be
   * shared (2026-11-27). Only a visibility of exactly "public" or "private", for a room ID the record can hold, is
   * recorded. A record that isn't Runner's, or a sighting that can't be saved, counts as none, so the words are held.
   */
  private async sharedPublic(workspace_id: string, provenance: unknown): Promise<string[]> {
    const store = this.deps.sightings;
    if (store === undefined) return [];
    const visibility = typeof provenance === "object" && provenance !== null && Object.hasOwn(provenance, "room_visibility") ? (provenance as { room_visibility: unknown }).room_visibility : undefined;
    let raw: unknown;
    try {
      raw = await store.read();
    } catch {
      return [];
    }
    const record = parseSightings(raw);
    if (raw !== null && record === null) return [];
    let current = record;
    if ((visibility === "public" || visibility === "private") && isTrustRoomId(workspace_id)) {
      const next = sighted(record, workspace_id, visibility, this.now());
      if (next.changed) {
        try {
          await store.write(next.record);
        } catch {
          return [];
        }
      }
      current = next.record;
    }
    return sharedPublicRooms(await this.readShares(), current, this.now());
  }

  /** The fixed progress message for a held result, sent once, with a key stored first; a failure is tried at a later review. */
  private async tellHeld(entry: RunEntry) {
    let sub = this.current(entry).submission as Submission;
    if (sub.told) return;
    if (sub.told_key === null) {
      sub = { ...sub, told_key: this.newId() };
      await this.put({ ...this.current(entry), submission: sub });
    }
    try {
      await this.deps.poller.request("send_message", { workspace_id: entry.workspace_id, task_id: entry.task_id, body: HELD_STATUS, idempotency_key: sub.told_key });
      await this.put({ ...this.current(entry), submission: { ...(this.current(entry).submission as Submission), told: true } });
      this.log("lifecycle.progress", "result_held", entry);
    } catch (error) {
      if (!(error instanceof GatewayError)) throw error;
      this.log("lifecycle.progress", "unsent", entry, { status: error.status, code: error.code });
    }
  }
}

/**
 * The record a submit or release carries (slice 5): the run's entries, an Auto run's several or an explicit run's one, or
 * null. A record stored before Auto holds one entry as `specialist_run`.
 */
function recordOf(entry: RunEntry): SpecialistRun[] | null {
  if (entry.specialist_runs && entry.specialist_runs.length > 0) return entry.specialist_runs;
  return entry.specialist_run ? [entry.specialist_run] : null;
}

/** An Auto run's specialist runs are confirmed stopped with it (slice 6). */
const delegationsOf = (entry: RunEntry) => ({ delegations: modeOfFactsKey(entry.consumed?.facts_key) === AUTO });

function askView(entry: RunEntry, decision: Decision & { outcome: "ask" }, detail: TaskDetail): AskView {
  const facts = decision.facts;
  return {
    workspace_id: entry.workspace_id,
    task_id: entry.task_id,
    reason: decision.reason,
    room_visibility: facts.room_visibility,
    requester: facts.requester,
    authors: facts.authors,
    tools: facts.tools,
    ...(facts.specialist === undefined ? {} : { specialist: facts.specialist }),
    ...(facts.delegates === undefined ? {} : { delegates: [...facts.delegates] }),
    ...(facts.deliverable_types === undefined ? {} : { deliverable_types: [...facts.deliverable_types] }),
    ...(facts.references === true ? { references: true as const } : {}),
    network: facts.network,
    caps: facts.caps,
    repository: facts.repository,
    inputs: detail.prompt?.inputs.map(({ input, text }) => ({ input, text })) ?? [],
  };
}

export type LoopPoller = Pick<Poller, "pollOnce" | "nextWaitMs">;

/**
 * Runner's loop with the lifecycle: a poll, then a lifecycle pass, then the wait. A local stop (`signal`) ends it at once,
 * a run included, and nothing is called after it; a revoked agent ends it too.
 */
export async function runWithLifecycle(poller: LoopPoller, lifecycle: Lifecycle, clock: Clock, signal: AbortSignal, bell?: NudgeBell): Promise<"stopped" | "revoked"> {
  while (!signal.aborted) {
    const polled = await poller.pollOnce();
    if (polled === "revoked") return "revoked";
    if (signal.aborted) break;
    if (polled === "ok") {
      const outcome = await lifecycle.tick(signal);
      if (outcome !== "idle") return outcome;
    }
    // A nudge (M7 step 14) only ends this wait early: the next poll and tick are the ordinary ones.
    await waitForNext(clock, poller.nextWaitMs(polled), polled, signal, bell);
  }
  return "stopped";
}

/** Scans of a thread that couldn't be read before the fixed note is posted anyway, and the waits between them. */
export const MAX_NOTE_SCANS = 6;
export const SCAN_FIRST_WAIT_MS = 5 * 60 * 1000;
export const SCAN_LONGEST_WAIT_MS = 60 * 60 * 1000;
/** The most pages of a task's thread read to find whether a note landed. */
const NOTE_PAGES = 40;
/** A note's reference: a fixed-shape tag from its key, which says nothing of the key. */
async function referenceOf(key: string): Promise<string> {
  return `rr_${(await sha256Hex(new TextEncoder().encode(`runner-report:${key}`))).slice(0, 16)}`;
}
/** A value that is a fixed code, or undefined. */
const codeOf = (v: unknown): string | undefined => (typeof v === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(v) ? v : undefined);

/** A failed start's cause as a code: the adapter's `start_failed:<code>`, or its own bare code; `unknown` otherwise. */
function startCause(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  const code = message.startsWith("start_failed:") ? message.slice("start_failed:".length) : message;
  return /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : "unknown";
}

const homeOf = (deps: Pick<LifecycleDeps, "home">) => (deps.home === undefined ? {} : { runner_home: deps.home });

/** The run policy as it stands: a function's answer read now, or the value given. A read that throws is no policy. */
async function readConfig(config: LifecycleDeps["config"]): Promise<unknown> {
  try {
    return typeof config === "function" ? await (config as () => unknown)() : config;
  } catch {
    return null;
  }
}

/** F-5: what pruning reads of a room in the owner's policy. */
type RoomPolicyLike = { room_id: string; tools: readonly string[]; network: readonly string[] };
