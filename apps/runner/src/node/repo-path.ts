/**
 * The repository path on the owner's machine (M7 step 10; RUNNER.md "Workroom repository and local task copy"). The
 * lifecycle calls it for a room whose owner named a repository in Runner's configuration:
 *
 * - **The broker** (`RepoBroker`) asks Podster for the task's token with `get_repo_access`, the only place in Runner that
 *   does, and holds it in memory, keyed by task, outside every container. A call that comes within 6 minutes of its
 *   expiry asks again, which the server answers only after every check again (a full recheck; it never extends a token).
 *   Each refusal is reported by its code. A token GitHub stops taking (`401`) is dropped as revoked.
 * - **`prepare`** checks the answer against the owner's scope, reads the repository from GitHub by its numeric ID, refuses
 *   one whose default branch isn't under ADR 0009's rules, reads the commit the run starts from, makes a fresh Git folder
 *   in Runner's home and a fresh work tree in the task's folder, fetches exactly one branch, checks out the task branch at
 *   that commit, and verifies the head and a clean tree before answering it for the decision to pin.
 * - **`publish`**, after the run's container is confirmed stopped, asks for the token again (renewing after a full
 *   recheck if it's due), checks the repository and its rules again, walks the work tree without following anything and
 *   refuses any link or `.git` look-alike the task left, refuses a change under `.github/workflows/`, commits on top of the pinned commit under a fixed identity,
 *   pushes the one task branch, and opens its pull request, or finds the one it opened before, and verifies it.
 *
 * Host-side folder access goes through `safe-fs.ts` (`lstat`, `O_NOFOLLOW`, `realpath`; L3 on #459). Git runs as
 * `git.ts` says (L2 on #459). Logs carry IDs and codes only.
 */
import { holdSecret } from "../core/known-secrets.js";
import { lstat, opendir, realpath, rm } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { GatewayError, meaningOf } from "../core/errors.js";
import type { Publication, PublishWords, RepoTask, RepositoryPath } from "../core/lifecycle.js";
import { pullText } from "../core/pull-text.js";
import {
  checkCommitSize,
  checkProtected,
  COMMIT_IDENTITY,
  COMMIT_LIMITS,
  WORK_TREE_EXCLUDE,
  fetchArgs,
  gitFailureCause,
  gitFailureCode,
  gitVersionSupported,
  GITHUB,
  hardening,
  isCommit,
  locate,
  NO_FETCH_HEAD_VERSION,
  parseGitVersion,
  pushArgs,
  readAccess,
  readPullRequest,
  readRef,
  readRepository,
  readStagedChanges,
  renewDue,
  RepoPathError,
  taskBranch,
  type GitHubRequest,
  type RepoAccess,
  type RepoScope,
  type RepoStage,
} from "../core/repository.js";
import type { Clock, Logger } from "../core/runtime.js";
import { foldedSegment } from "../core/tool-policy.js";
import { checkedHelper, findGit, GIT_OUTPUT_CUT, GIT_TIMED_OUT, gitCli, type GitExec, type GitResult } from "./git.js";
import { githubApi, type GitHubCall } from "./github-api.js";
import { ensureFolder, MAX_FOLDER_ENTRIES, readNoFollow, removeOwnFolder, writeNew } from "./safe-fs.js";

/** Podster's refusals of `get_repo_access` worth asking again later; any other refusal is final for this attempt. */
const PASSING = new Set(["repo_access_busy", "rate_limited", "provider_unavailable", "standing_unknown", "repo_access_unavailable"]);

/** How Runner asks Podster for something as its agent: `Poller.request`. An authority error throws, and ends the run. */
export type AgentRequest = (capability: "get_repo_access", args: Record<string, unknown>) => Promise<unknown>;

const key = (workspace_id: string, task_id: string) => `${workspace_id}/${task_id}`;

/** Holds each task's token in memory, outside every container, and asks Podster again only when it's due. */
export class RepoBroker {
  private readonly held = new Map<string, RepoAccess>();
  /** Each held token's release from exact-match redaction (`known-secrets.ts`). */
  private readonly releases = new Map<string, () => void>();
  private drop(k: string) {
    this.held.delete(k);
    this.releases.get(k)?.();
    this.releases.delete(k);
  }
  private readonly request: AgentRequest;
  private readonly clock: Clock;
  private readonly log: Logger;
  constructor(request: AgentRequest, clock: Clock, log: Logger) {
    this.request = request;
    this.clock = clock;
    this.log = log;
  }

  /** The task's token, checked against the owner's scope: the one held, or a new one after the server's full recheck. */
  async access(workspace_id: string, task_id: string, scope: RepoScope): Promise<RepoAccess> {
    const k = key(workspace_id, task_id);
    const held = this.held.get(k);
    const ids = { workspace: workspace_id, task: task_id };
    if (held && !renewDue(held, this.clock.now())) return held;
    let answer: unknown;
    try {
      answer = await this.request("get_repo_access", { workspace_id, task_id });
    } catch (error) {
      this.drop(k);
      if (!(error instanceof GatewayError)) throw error;
      const meaning = meaningOf(error);
      // An authority error is the lifecycle's: it stops everything and retires the key.
      if (meaning === "authority") throw error;
      this.log("repo.access", "refused", { ...ids, status: error.status, code: error.code });
      if (meaning === "transient" || meaning === "rate_limited" || PASSING.has(error.code)) throw new RepoPathError(error.code === "unknown" ? "access_unavailable" : error.code, true);
      throw new RepoPathError(error.code === "unknown" ? "access_refused" : error.code);
    }
    let access: RepoAccess;
    try {
      access = readAccess(answer, scope, this.clock.now());
    } catch (error) {
      this.drop(k);
      this.log("repo.access", "refused", error instanceof RepoPathError ? { ...ids, code: error.code, ...error.detail } : { ...ids, code: "access_invalid" });
      throw error;
    }
    this.drop(k);
    this.held.set(k, access);
    this.releases.set(k, holdSecret(access.token));
    this.log("repo.access", held ? "renewed" : "issued", ids);
    return access;
  }

  /** A token GitHub no longer takes: dropped and reported, so the next use asks Podster again. */
  revoked(workspace_id: string, task_id: string): void {
    this.drop(key(workspace_id, task_id));
    this.log("repo.access", "revoked", { workspace: workspace_id, task: task_id });
  }

  forget(workspace_id: string, task_id: string): void {
    this.drop(key(workspace_id, task_id));
  }

  /** How many tokens are held, for tests. */
  get size(): number {
    return this.held.size;
  }
}

export type RepoPathDeps = {
  /** Runner's home. Each task's Git folder is under `git/` in it, never in a folder a container mounts. */
  home: string;
  broker: RepoBroker;
  git: GitExec;
  github: GitHubCall;
  /** Runner's credential helper (`git.ts`'s `checkedHelper`). */
  helper: string;
  log: Logger;
  /** Waits between reads of a pull request whose head lags the push. */
  wait?: (ms: number) => Promise<void>;
  /** The web app's origin for the task's page link, from `appOriginFor`'s fixed table; null leaves the link out. */
  app_origin?: string | null;
  /** How long Git may take to list the folders it ignores; `IGNORED_LIST_TIMEOUT_MS` unless a test sets it. */
  ignored_list_timeout_ms?: number;
  /** Whether Git takes `fetch --no-write-fetch-head` (2.29 or later, read at setup); true unless set. */
  fetch_head?: boolean;
  /** The most one publish commits; `COMMIT_LIMITS` unless a test sets it. */
  commit_limits?: { files: number; bytes: number; file_bytes: number };
};

/**
 * How long listing the ignored folders may take before the publish refuses (`work_tree_timeout`). It runs before the
 * walk, over a tree the task wrote, and the lifecycle runs one task at a time: a `.gitignore` that is a pipe would
 * otherwise hold every task for `GIT_TIMEOUT_MS`. **Proposed** figure.
 */
export const IGNORED_LIST_TIMEOUT_MS = 30_000;

/** Reads of a pull request whose head still shows the commit before the push, and the wait between them. */
export const PR_READS = 5;
export const PR_READ_WAIT_MS = 2_000;
/** How long `git --version` may take at setup. */
export const GIT_VERSION_TIMEOUT_MS = 10_000;

export class GitRepositoryPath implements RepositoryPath {
  private readonly deps: RepoPathDeps;
  constructor(deps: RepoPathDeps) {
    this.deps = deps;
  }

  /** A task's Git folder: in Runner's home, apart from the work tree, which is the task's folder. */
  gitDir(workspace_id: string, task_id: string): string {
    return join(this.deps.home, "git", workspace_id, task_id);
  }

  private async api(task: RepoTask, access: RepoAccess, request: GitHubRequest, signal: AbortSignal): Promise<{ status: number; body: unknown }> {
    try {
      return await this.deps.github(request, access.token, signal);
    } catch (error) {
      if (error instanceof RepoPathError && error.code === "token_revoked") this.deps.broker.revoked(task.workspace_id, task.task_id);
      throw error;
    }
  }

  private async read(task: RepoTask, access: RepoAccess, request: GitHubRequest, signal: AbortSignal, missing: string): Promise<unknown> {
    const answer = await this.api(task, access, request, signal);
    if (answer.status === 404) throw new RepoPathError(missing);
    if (answer.status === 403 || answer.status === 429) throw new RepoPathError("github_refused", true);
    if (answer.status >= 500) throw new RepoPathError("github_unavailable", true);
    if (answer.status !== 200) throw new RepoPathError("github_refused");
    return answer.body;
  }

  /** The repository as GitHub has it, held to the scope, with its default branch under the rules Podster sets up for its source (`checkProtected`). */
  private async checked(task: RepoTask, access: RepoAccess, signal: AbortSignal): Promise<{ default_branch: string; public: boolean }> {
    const scope = scopeOf(task);
    const repo = readRepository(await this.read(task, access, GITHUB.repository(scope.full_name), signal, "repository_gone"), scope, task.task_id);
    // A branch with no rules is answered as an empty list, or not at all where rules aren't available: both refuse.
    const rules = await this.api(task, access, GITHUB.rules(scope.full_name, repo.default_branch), signal);
    checkProtected(rules.status === 200 ? rules.body : null, access.source);
    return repo;
  }

  private async git(task: RepoTask, args: string[], opts: { secret?: string; signal: AbortSignal; timeout_ms?: number; input?: string }): Promise<GitResult> {
    const helper = opts.secret === undefined ? null : this.deps.helper;
    return this.deps.git([...hardening(helper), ...locate(this.gitDir(task.workspace_id, task.task_id), task.task_folder), ...args], { secret: opts.secret, signal: opts.signal, timeout_ms: opts.timeout_ms, ...(opts.input === undefined ? {} : { input: opts.input }) });
  }

  /**
   * Runner's own `info/exclude` in the task's Git folder: the tools' cache folders (`WORK_TREE_CACHES`) and the default
   * ignore list (`WORK_TREE_DEFAULT_IGNORE`: dependency folders, build output, scratch, `.DS_Store` and `.env` files), so
   * nothing untracked there is ever committed, and `ignoredFolders` names the folders so the work tree check skips them.
   * A tracked file under one is still committed. Written at checkout, and again before a publish if it isn't exactly that.
   */
  private async excludeCaches(task: RepoTask): Promise<void> {
    const gitDir = this.gitDir(task.workspace_id, task.task_id);
    const info = await ensureFolder(gitDir, join(gitDir, "info"));
    const path = join(info, "exclude");
    if ((await readNoFollow(path, 4096)) === WORK_TREE_EXCLUDE) return;
    await rm(path, { force: true });
    await writeNew(path, WORK_TREE_EXCLUDE);
  }

  /**
   * The folders Git ignores whole, anywhere in the work tree (the owner's ruling of 2026-11-20): excluded, and holding
   * nothing the repository tracks, so `git add --all` never reads into them and nothing in them can reach the commit.
   * Only these are left out of the work tree check; one holding a tracked file is listed file by file instead, and walked
   * as usual. What counts as ignored is the repository's own `.gitignore` files and Runner's `info/exclude`, nothing
   * else (`core.excludesFile=/dev/null` in `hardening`, and no global or system configuration in `gitEnv`).
   */
  private async ignoredFolders(task: RepoTask, signal: AbortSignal): Promise<Set<string>> {
    const args = ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory", "--", ":/"];
    const listed = await this.git(task, args, { signal, timeout_ms: this.deps.ignored_list_timeout_ms ?? IGNORED_LIST_TIMEOUT_MS });
    if (listed.code === GIT_TIMED_OUT) throw new RepoPathError("work_tree_timeout");
    if (listed.code === GIT_OUTPUT_CUT) throw new RepoPathError("work_tree_ignored_too_many");
    if (listed.code !== 0 || listed.stdout_bytes === undefined) throw new RepoPathError("commit_failed");
    return wholeFolders(listed.stdout_bytes);
  }

  /**
   * Refuses (`work_tree_workflow`) when what would be committed adds, changes, deletes or renames anything under
   * `.github/workflows/` (BUILDS.md rule 1): every path the index differs in from the pinned commit, renames read as a
   * deletion and an addition, so both sides count. Runs after `git add --all`, so a workflow file the task made counts,
   * and one the repository tracks that the task left alone doesn't. GitHub refuses such a push from the App anyway.
   */
  private async noWorkflowChange(task: RepoTask & { base_commit: string }, signal: AbortSignal): Promise<void> {
    const args = ["diff", "--cached", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", "--end-of-options", task.base_commit, "--"];
    const listed = await this.git(task, args, { signal });
    if (listed.code === GIT_OUTPUT_CUT) throw new RepoPathError("work_tree_too_large");
    if (listed.code !== 0 || listed.stdout_bytes === undefined) throw new RepoPathError("commit_failed");
    if (touchesWorkflows(listed.stdout_bytes)) throw new RepoPathError("work_tree_workflow");
  }

  /**
   * Refuses a commit-to-be over `COMMIT_LIMITS` (`work_tree_too_large`, `work_tree_file_too_large`), measured from the
   * index after `git add --all`: every path it differs in from the pinned commit, and the size of each blob it adds or
   * changes, read from Git's object store by ID (`cat-file --batch-check`), never from the work tree. A list past the
   * 1 MB Runner reads is too many paths.
   */
  private async withinLimits(task: RepoTask & { base_commit: string }, signal: AbortSignal): Promise<string[]> {
    const args = ["diff", "--cached", "--raw", "-z", "--no-renames", "--no-abbrev", "--no-ext-diff", "--no-textconv", "--end-of-options", task.base_commit, "--"];
    const listed = await this.git(task, args, { signal });
    if (listed.code === GIT_OUTPUT_CUT) throw new RepoPathError("work_tree_too_large");
    if (listed.code !== 0 || listed.stdout_bytes === undefined) throw new RepoPathError("commit_failed");
    const limits = this.deps.commit_limits ?? COMMIT_LIMITS;
    const staged = readStagedChanges(listed.stdout_bytes);
    if (staged.paths > limits.files) throw new RepoPathError("work_tree_too_large");
    if (staged.blobs.length === 0) return staged.names;
    const sized = await this.git(task, ["cat-file", "--batch-check=%(objectsize)"], { signal, input: staged.blobs.map((id) => `${id}\n`).join("") });
    if (sized.code === GIT_OUTPUT_CUT) throw new RepoPathError("work_tree_too_large");
    const lines = sized.stdout.split("\n");
    if (lines.at(-1) === "") lines.pop();
    if (sized.code !== 0 || lines.length !== staged.blobs.length || !lines.every((line) => /^(0|[1-9][0-9]{0,14})$/.test(line))) throw new RepoPathError("commit_failed");
    checkCommitSize(staged.paths, lines.map(Number), limits);
    return staged.names;
  }

  private async head(task: RepoTask, signal: AbortSignal, rev = "HEAD"): Promise<string> {
    const answer = await this.git(task, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${rev}^{commit}`], { signal });
    const sha = answer.stdout.trim();
    if (answer.code !== 0 || !isCommit(sha)) throw new RepoPathError("checkout_unverified");
    return sha;
  }

  private async clean(task: RepoTask, signal: AbortSignal): Promise<boolean> {
    const answer = await this.git(task, ["status", "--porcelain=v1", "--untracked-files=all", "--ignored=no"], { signal });
    if (answer.code !== 0) throw new RepoPathError("checkout_unverified");
    return answer.stdout === "";
  }

  /**
   * The task's folder never holds Runner's home or sits in it, checked both as written and as the file system resolves
   * them (ruling 4 on #462). The policy refuses such a configuration too; this holds whatever reaches here.
   */
  private async apart(task: RepoTask): Promise<void> {
    const plain = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
    const root = dirname(dirname(task.task_folder));
    if (plain(root, this.deps.home) || plain(task.task_folder, this.deps.home)) throw new RepoPathError("path_unsafe");
    const real = async (p: string) => {
      // The nearest part of the path that exists, resolved: a folder not made yet is judged by where it would land.
      let at = p;
      for (;;) {
        try {
          return join(await realpath(at), relative(at, p));
        } catch {
          const up = dirname(at);
          if (up === at) return p;
          at = up;
        }
      }
    };
    if (plain(await real(root), await real(this.deps.home))) throw new RepoPathError("path_unsafe");
  }

  /**
   * The commit the run starts from, read from GitHub's API: what Runner last pushed, while the task branch still points
   * at it; else the default branch's head. A task branch someone else moved is never built on.
   */
  private async startOf(task: RepoTask & { continue_from: string | null }, access: RepoAccess, signal: AbortSignal): Promise<{ start: string; from: string; public: boolean }> {
    const scope = scopeOf(task);
    const { default_branch, public: open } = await this.checked(task, access, signal);
    const branch = task.repository.branch;
    if (task.continue_from !== null) {
      if (!isCommit(task.continue_from)) throw new RepoPathError("record_invalid");
      const head = readRef(await this.read(task, access, GITHUB.ref(scope.full_name, branch), signal, "task_branch_gone"), branch);
      if (head !== task.continue_from) throw new RepoPathError("task_branch_moved");
      return { start: head, from: branch, public: open };
    }
    const start = readRef(await this.read(task, access, GITHUB.ref(scope.full_name, default_branch), signal, "default_branch_gone"), default_branch);
    return { start, from: default_branch, public: open };
  }

  async prepare(task: RepoTask & { continue_from: string | null }, signal: AbortSignal): Promise<{ repository_id: string; base_commit: string; public: boolean }> {
    await this.apart(task);
    const scope = scopeOf(task);
    const access = await inStage("access", () => this.deps.broker.access(task.workspace_id, task.task_id, scope));
    // GitHub's API, before any Git command: a failure here is the facts check's, not the fetch's (#520).
    const { start, from, public: open } = await inStage("facts", () => this.startOf(task, access, signal));
    const branch = task.repository.branch;
    // Host Git from here on: the fetch names its own stage; everything else is the checkout's, on this machine only.
    await inStage("checkout", async () => {
      // A fresh Git folder and a fresh work tree, both made by Runner, mode 0700, through no link.
      const gitDir = this.gitDir(task.workspace_id, task.task_id);
      await removeOwnFolder(gitDir);
      await removeOwnFolder(task.task_folder);
      await ensureFolder(join(this.deps.home, "git"), gitDir, { makeRoot: true });
      await ensureFolder(dirname(dirname(task.task_folder)), task.task_folder, { makeRoot: true });
      // No templates, so no sample hooks or anything else from the system's Git is copied in.
      if ((await this.git(task, ["init", "--quiet", "--template="], { signal })).code !== 0) throw new RepoPathError("git_init_failed");
      await this.excludeCaches(task);
      const fetched = await this.git(task, fetchArgs(scope.full_name, from, "refs/runner/start", this.deps.fetch_head ?? true), { secret: access.token, signal });
      if (fetched.code !== 0) throw this.gitFailure(task, fetched, "fetch");
      // Pinned and verified: the commit fetched must be the one GitHub's API named; a branch that moved between is retried.
      if ((await this.head(task, signal, "refs/runner/start")) !== start) throw new RepoPathError("base_moved", true);
      if ((await this.git(task, ["checkout", "--quiet", "--no-track", "-b", branch, start], { signal })).code !== 0) throw new RepoPathError("checkout_failed");
      if ((await this.head(task, signal)) !== start || !(await this.clean(task, signal))) throw new RepoPathError("checkout_unverified");
    });
    this.deps.log("repo.checkout", "verified", { workspace: task.workspace_id, task: task.task_id });
    // F-5: GitHub's read of the repository's visibility, from the same checked read, so the run policy counts it as private
    // until Runner has read it public.
    return { repository_id: String(scope.provider_repo_id), base_commit: start, public: open };
  }

  async publish(task: RepoTask & { base_commit: string; reviewed?: boolean } & Partial<PublishWords>, signal: AbortSignal): Promise<Publication> {
    const scope = scopeOf(task);
    const branch = task.repository.branch;
    // The task's ID is checked before the words name it.
    taskBranch(task.task_id);
    const text = pullText({ workspace_id: task.workspace_id, task_id: task.task_id, title: task.title ?? null, change_type: task.change_type ?? null, app_origin: this.deps.app_origin ?? null });
    // Renewed after a full server recheck when it's due: a run can outlast the hour a token lives.
    const access = await this.deps.broker.access(task.workspace_id, task.task_id, scope);
    const { default_branch, public: open } = await this.checked(task, access, signal);
    // F-2 (S-34; RUNNER.md lifecycle step 9): a pushed branch and a pull request are outputs, and a public repository is a
    // public destination, so they default to the owner's review. Refused on GitHub's fresh read, before any Git command,
    // unless the owner said yes to this run's publication: nothing is committed, pushed or opened.
    if (open && task.reviewed !== true) throw new RepoPathError("repository_public_unreviewed");
    await this.apart(task);
    await this.excludeCaches(task);
    await checkWorkTree(task.task_folder, MAX_FOLDER_ENTRIES, await this.ignoredFolders(task, signal));
    // Nothing in a container can reach the Git folder, so its head is the pinned commit, or Runner's own one commit on
    // it from an earlier try that a passing failure stopped (ruling 5 on #462); anything else refuses.
    const before = await this.head(task, signal);
    if (before !== task.base_commit && (await this.head(task, signal, "HEAD^")) !== task.base_commit) throw new RepoPathError("checkout_moved");
    // `:/` names the whole work tree from its top, whatever Git's working folder is.
    if ((await this.git(task, ["add", "--all", "--", ":/"], { signal })).code !== 0) throw new RepoPathError("commit_failed");
    await this.noWorkflowChange(task, signal);
    // Issue 980 (ruling 104): the paths changed from the pinned commit, for the work log's observed part.
    const changed_paths = await this.withinLimits(task, signal);
    if (before === task.base_commit) {
      if (await this.clean(task, signal)) return { kind: "no_changes" };
      const identity = ["-c", `user.name=${COMMIT_IDENTITY.name}`, "-c", `user.email=${COMMIT_IDENTITY.email}`];
      const committed = await this.git(task, [...identity, "commit", "--quiet", "--no-verify", "--no-gpg-sign", "--cleanup=verbatim", "-m", text.commit_message], { signal });
      if (committed.code !== 0) throw new RepoPathError("commit_failed");
    } else if (!(await this.clean(task, signal))) throw new RepoPathError("commit_unexpected");
    const commit = await this.head(task, signal);
    // Exactly one commit of Runner's on top of the pinned one.
    if ((await this.head(task, signal, "HEAD^")) !== task.base_commit) throw new RepoPathError("commit_unexpected");

    const pushed = await this.git(task, pushArgs(scope.full_name, branch, default_branch), { secret: access.token, signal });
    if (pushed.code !== 0) throw this.gitFailure(task, pushed, "push");
    if (!pushed.stdout.split("\n").some((line) => /^[*= ]\t/.test(line) && line.includes(`refs/heads/${branch}:refs/heads/${branch}`))) throw new RepoPathError("push_unconfirmed");

    const want = { scope, branch, default_branch, commit };
    const opened = await this.api(task, access, GITHUB.openPull(scope.full_name, text, branch, default_branch), signal);
    if (opened.status !== 201 && opened.status !== 422) {
      if (opened.status >= 500 || opened.status === 403 || opened.status === 429) throw new RepoPathError("github_unavailable", true);
      throw new RepoPathError("pull_request_refused");
    }
    // A 422 is one already open from the task branch: Runner's own from an earlier run, read and held to the same checks.
    // GitHub can show a pull request's head from before the push for a moment, so a lagging head is read again, a few
    // times, before it counts as a passing failure (ruling 5 on #462). Every other mismatch refuses at once.
    let pr: number | null = null;
    let body: unknown = opened.status === 201 ? opened.body : null;
    for (let read = 0; pr === null; read++) {
      if (body === null) {
        const found = await this.read(task, access, GITHUB.findPull(scope.full_name, branch, default_branch), signal, "pull_request_not_found");
        if (!Array.isArray(found) || found.length !== 1) throw new RepoPathError("pull_request_not_found");
        body = found[0];
      }
      try {
        pr = readPullRequest(body, want);
      } catch (error) {
        if (!(error instanceof RepoPathError) || error.code !== "pull_request_commit_changed") throw error;
        if (read + 1 >= PR_READS) throw new RepoPathError("pull_request_commit_changed", true);
        body = null;
        await (this.deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(PR_READ_WAIT_MS);
      }
    }
    this.deps.log("repo.publish", "pull_request", { workspace: task.workspace_id, task: task.task_id, count: pr });
    return { kind: "published", branch, commit, pr_number: pr, changed_paths };
  }

  async isPublic(task: RepoTask, signal: AbortSignal): Promise<boolean> {
    const access = await this.deps.broker.access(task.workspace_id, task.task_id, scopeOf(task));
    return (await this.checked(task, access, signal)).public;
  }

  forget(workspace_id: string, task_id: string): void {
    this.deps.broker.forget(workspace_id, task_id);
  }

  async clear(task: { workspace_id: string; task_id: string; task_folder: string; workspace_root: string }): Promise<void> {
    try {
      // Only the task's own folder under the policy's workspace root, apart from Runner's home, through no link.
      if (task.task_folder !== join(task.workspace_root, task.workspace_id, task.task_id)) throw new RepoPathError("task_folder_unsafe");
      await this.apart({ ...task, repository: { full_name: "", provider_repo_id: 0, branch: "" } });
      let present = true;
      for (const p of [join(task.workspace_root, task.workspace_id), task.task_folder]) {
        const info = await lstat(p).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return null;
          throw error;
        });
        if (info === null) {
          present = false;
          break;
        }
        if (info.isSymbolicLink() || !info.isDirectory()) throw new RepoPathError("task_folder_unsafe");
      }
      if (present) {
        if (relative(await realpath(task.workspace_root), await realpath(task.task_folder)) !== join(task.workspace_id, task.task_id)) throw new RepoPathError("task_folder_unsafe");
        await removeOwnFolder(task.task_folder);
      }
      await removeOwnFolder(this.gitDir(task.workspace_id, task.task_id));
    } catch (error) {
      if (error instanceof RepoPathError) throw error;
      throw new RepoPathError("task_folder_unsafe");
    }
  }

  /**
   * A failed fetch or push, by a fixed code (`gitFailureCause`, `gitFailureCode`; #520): the cause is read from Git's exit
   * code and words, which are matched there and never kept or logged. The error carries the stage and Git's exit code
   * for the local diagnostics file. A refused credential drops the token, so the next use asks Podster again.
   */
  private gitFailure(task: RepoTask, result: GitResult, op: "fetch" | "push"): RepoPathError {
    const { code, transient, revoke } = gitFailureCode(gitFailureCause(result, op), op);
    if (revoke) this.deps.broker.revoked(task.workspace_id, task.task_id);
    return new RepoPathError(code, transient, { stage: op, exit_code: result.code });
  }
}

/** Runs one stage of a checkout, naming the stage on a refusal that doesn't name one yet (#520). */
async function inStage<T>(stage: RepoStage, step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    if (!(error instanceof RepoPathError) || error.detail.stage !== undefined) throw error;
    const named = new RepoPathError(error.code, error.transient, { ...error.detail, stage });
    if (error.stack !== undefined) named.stack = error.stack;
    throw named;
  }
}

const scopeOf = (task: RepoTask): RepoScope => ({ full_name: task.repository.full_name, provider_repo_id: task.repository.provider_repo_id });

const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * A name read as bytes, as text only when it is valid UTF-8 that encodes back to the same bytes; otherwise the publish
 * refuses (`work_tree_name`). Node reads a name that isn't UTF-8 as one with U+FFFD in it, which could name another
 * entry: the walk would check that one twice and never the real one, and Git's list could skip the wrong folder.
 */
export function nameOf(bytes: Uint8Array): string {
  let name: string;
  try {
    name = UTF8.decode(bytes);
  } catch {
    throw new RepoPathError("work_tree_name");
  }
  if (!Buffer.from(name, "utf8").equals(bytes)) throw new RepoPathError("work_tree_name");
  return name;
}

/**
 * The folders in `git ls-files -z --others --ignored --directory`'s answer, read as bytes, relative to the work tree's
 * top: only entries Git names with a trailing `/`, which it does for a folder it ignores whole. Any entry that isn't
 * valid UTF-8 refuses. An ignored file, a link Git ignores (Git names a link as a file), and anything with an empty,
 * `.` or `..` part are left out, so they are walked. A folder with any other listed entry beneath it is left out too
 * (the review of #508): when everything in a folder is ignored, Git lists the folder and also the ignored entries in
 * it (`f/` and `f/.env`, `x/` and `x/node_modules/`), so skipping `f` would never `lstat` a link `f/.env`, and skipping
 * `x` would never read the entries of `x/node_modules`, where a `.git` look-alike must refuse. Such a parent is walked
 * as usual, and only the deepest listed folders are skipped.
 */
export function wholeFolders(listing: Uint8Array): Set<string> {
  const entries: string[] = [];
  const bytes = Buffer.from(listing.buffer, listing.byteOffset, listing.byteLength);
  for (let at = 0; at < bytes.length; ) {
    const end = bytes.indexOf(0, at);
    entries.push(nameOf(bytes.subarray(at, end === -1 ? bytes.length : end)));
    at = end === -1 ? bytes.length : end + 1;
  }
  // Every folder some listed entry lies beneath, whatever that entry is.
  const parents = new Set<string>();
  for (const entry of entries) {
    const trimmed = entry.endsWith("/") ? entry.slice(0, -1) : entry;
    for (let slash = trimmed.indexOf("/"); slash !== -1; slash = trimmed.indexOf("/", slash + 1)) parents.add(trimmed.slice(0, slash));
  }
  const folders = new Set<string>();
  for (const entry of entries) {
    if (!entry.endsWith("/")) continue;
    const parts = entry.slice(0, -1).split("/");
    const name = parts.join("/");
    if (parts.every((part) => part !== "" && part !== "." && part !== "..") && !parents.has(name)) folders.add(name);
  }
  return folders;
}

/**
 * Whether a NUL-separated list of changed paths (relative to the work tree's top) names anything under
 * `.github/workflows/`, each part compared as a file system might see it (`foldedSegment`), so `.GitHub/Workflows/x.yml`
 * counts too. Only the top-level folder counts: it is the only one GitHub runs workflows from.
 */
export function touchesWorkflows(listing: Uint8Array): boolean {
  const bytes = Buffer.from(listing.buffer, listing.byteOffset, listing.byteLength);
  for (let at = 0; at < bytes.length; ) {
    const end = bytes.indexOf(0, at);
    const parts = bytes.subarray(at, end === -1 ? bytes.length : end).toString("utf8").split("/");
    if (parts.length >= 2 && foldedSegment(parts[0]) === ".github" && foldedSegment(parts[1]) === "workflows") return true;
    at = end === -1 ? bytes.length : end + 1;
  }
  return false;
}

/**
 * The work tree, walked with `lstat` and never through a link, before anything is committed from it: no link of any
 * kind, nothing named `.git` or folding to it at any depth (a nested repository would be read by host Git), and no more
 * entries than the folder bound allows. `ignored` names folders Git ignores whole (`ignoredFolders`), relative to the
 * top. One is skipped only when the walk reaches it, so a link on the way to it refuses first, and only when it is
 * itself a real folder, not a link. Every name is read as bytes and must be valid UTF-8 (`nameOf`). Its own entries are still read and counted against the bound, so that no `.git`
 * look-alike sits where host Git looks for a nested repository; nothing below them is walked or counted, since nothing
 * in it is ever committed (`node_modules/.bin`, a virtual environment and uv's cache hold links of their own). A link
 * Git ignores as a file still refuses.
 */
export async function checkWorkTree(folder: string, maxEntries = MAX_FOLDER_ENTRIES, ignored: ReadonlySet<string> = new Set()): Promise<void> {
  const stack = [folder];
  const skip = new Set([...ignored].map((name) => join(folder, name)));
  let entries = 0;
  while (stack.length > 0) {
    const at = stack.pop() as string;
    const info = await lstat(at);
    if (info.isSymbolicLink()) throw new RepoPathError("work_tree_link");
    if (!info.isDirectory()) {
      if (!info.isFile()) throw new RepoPathError("work_tree_special");
      continue;
    }
    const skipped = skip.has(at);
    // Names as bytes (Node's types don't list "buffer" here, though it takes it), each checked before it is used.
    const dir = await opendir(at, { encoding: "buffer" as BufferEncoding });
    for await (const entry of dir) {
      if (++entries > maxEntries) throw new RepoPathError("work_tree_too_large");
      const raw: unknown = entry.name;
      if (!Buffer.isBuffer(raw)) throw new RepoPathError("work_tree_name");
      const name = nameOf(raw);
      if (foldedSegment(name) === ".git") throw new RepoPathError("work_tree_git");
      if (!skipped) stack.push(join(at, name));
    }
  }
}

/**
 * The repository path `run` uses: Git from a fixed place, Runner's own credential helper, and GitHub's API with no proxy
 * or trust from the environment. Null, with a log line by code, when any of them can't be had: a room with a repository
 * then refuses its tasks (`repository_unavailable`), and every other room runs as before.
 */
export async function hostRepositoryPath(home: string, request: AgentRequest, clock: Clock, log: Logger, opts: { git?: string | null; helper?: string; github?: GitHubCall; app_origin?: string | null } = {}): Promise<GitRepositoryPath | null> {
  const program = opts.git === undefined ? findGit() : opts.git;
  if (!program) {
    log("repo.setup", "unavailable", { code: "git_not_found" });
    return null;
  }
  let helper: string;
  try {
    helper = await checkedHelper(opts.helper);
  } catch {
    log("repo.setup", "unavailable", { code: "helper_unavailable" });
    return null;
  }
  let github: GitHubCall;
  try {
    github = opts.github ?? githubApi();
  } catch {
    log("repo.setup", "unavailable", { code: "environment_refused" });
    return null;
  }
  // An empty home for Git, so it reads no one's settings; the Git folders sit beside it, under `git/`.
  const gitHome = await ensureFolder(home, join(home, "git-home"));
  let git: GitExec;
  try {
    git = gitCli(program, gitHome);
  } catch {
    log("repo.setup", "unavailable", { code: "git_unavailable" });
    return null;
  }
  // Git 2.25 or later (#520, #525): an older one is refused once here, by its code, rather than as each task's failed
  // fetch; one older than 2.29 is not given `--no-write-fetch-head`. An answer that isn't Git's usual line is let
  // through as a current Git; a fetch it refuses then says `fetch_git_too_old`.
  const version = await git(["--version"], { timeout_ms: GIT_VERSION_TIMEOUT_MS }).catch(() => null);
  const parsed = version && version.code === 0 ? parseGitVersion(version.stdout) : null;
  if (parsed && !gitVersionSupported(parsed)) {
    log("repo.setup", "unavailable", { code: "git_too_old" });
    return null;
  }
  const fetch_head = parsed === null || gitVersionSupported(parsed, NO_FETCH_HEAD_VERSION);
  return new GitRepositoryPath({ home, broker: new RepoBroker(request, clock, log), git, github, helper, log, app_origin: opts.app_origin ?? null, fetch_head });
}
