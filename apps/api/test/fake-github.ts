// A stand-in for GitHub's REST API, for the provisioning tests (M5 step 4). It runs in the test runner, as the Workers'
// outbound service, so no test or CI run ever reaches GitHub. It checks what the real one would: the App's JWT is RS256
// under the provisioning App's key, names that App and lives under ten minutes, and every other call carries a token this
// fake issued. A test scripts how it misbehaves through `github-fake.example.com`, and reads back every call it saw.
// It keeps no token or key in what it reports, except the agent-token App's tokens (M5 step 6), which a test must see
// to show that none of them reaches a store, a log or an error, and which are made-up test values.
import { createVerify, generateKeyPairSync } from "node:crypto";

export const FAKE_GITHUB = { orgLogin: "podster-test-org", orgId: 4242, provisionAppId: 777001, installationId: 888001, mergeAppId: 777003, agentAppId: 777002, agentInstallationId: 888002, mergeInstallationId: 888003, mergeBotId: 990003 };
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
/** As GitHub hands an App's key out: PKCS#1 PEM. */
export const FAKE_APP_KEY_PEM = privateKey.export({ type: "pkcs1", format: "pem" }) as string;
// The agent-token App has a key of its own, so a token minted with the provisioning App's key is refused.
const agentPair = generateKeyPairSync("rsa", { modulusLength: 2048 });
export const FAKE_AGENT_KEY_PEM = agentPair.privateKey.export({ type: "pkcs1", format: "pem" }) as string;
// And the merge App (M5 step 7b) a third, with its own installation.
const mergePair = generateKeyPairSync("rsa", { modulusLength: 2048 });
export const FAKE_MERGE_KEY_PEM = mergePair.privateKey.export({ type: "pkcs1", format: "pem" }) as string;

type Ruleset = { id: number; name: string; target: string; enforcement: string; conditions: unknown; bypass_actors?: unknown[]; rules: unknown[]; source_type: string };
/** The repository settings Podster asks for at creation and reads back (the M5 security review's F7 and F8). */
type Settings = { has_issues: boolean; has_wiki: boolean; has_projects: boolean; has_discussions: boolean; allow_auto_merge: boolean; delete_branch_on_merge: boolean };
type Workflow = { default_workflow_permissions: string; can_approve_pull_request_reviews: boolean };
type Repo = { id: number; name: string; ownerId: number; private: boolean; archived: boolean; actionsEnabled: boolean; hasCommit: boolean; defaultBranch: string; rulesets: Ruleset[]; settings?: Settings; workflow?: Workflow; hideMergeSettings?: boolean; deleted?: boolean; files?: Record<string, string> };
/** What Podster asks for, and GitHub's defaults for what a creation call leaves out. */
const ASKED: Settings = { has_issues: false, has_wiki: false, has_projects: false, has_discussions: false, allow_auto_merge: false, delete_branch_on_merge: false };
const GITHUB_DEFAULTS: Settings = { has_issues: true, has_wiki: true, has_projects: true, has_discussions: false, allow_auto_merge: false, delete_branch_on_merge: false };
const READ_ONLY_WORKFLOWS: Workflow = { default_workflow_permissions: "read", can_approve_pull_request_reviews: false };
/**
 * A rate-limited answer, as GitHub's documentation describes them: `primary` is a 403 with `x-ratelimit-remaining: 0`
 * and the reset `seconds` from now; `secondary` a 403 whose message says a secondary rate limit was exceeded, with
 * `retry-after` if `seconds` is given; `429` a bare 429.
 */
export type Limited = { kind: "primary" | "secondary" | "429"; seconds?: number };
const limitedAnswer = ({ kind, seconds }: Limited) => {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (kind === "primary") Object.assign(headers, { "x-ratelimit-limit": "5000", "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + (seconds ?? 60)) });
  if (kind === "secondary" && seconds !== undefined) headers["retry-after"] = String(seconds);
  const message = kind === "secondary" ? "You have exceeded a secondary rate limit. Please wait a few minutes before you try again." : "API rate limit exceeded for installation ID 888002.";
  return new Response(JSON.stringify({ message, documentation_url: "https://docs.github.com/rest/overview/rate-limits-for-the-rest-api" }), { status: kind === "429" ? 429 : 403, headers });
};
type Script = {
  /** One per creation call, the last repeating: ok, taken, forbidden, error500, lost (made, then a 500), hang (made, then no answer in time), wrong_owner, no_id, limited (a primary rate limit), secondary (a secondary one). */
  create?: string[];
  /** The status for a token request, if not 201, or a rate limit. */
  token?: number | Limited;
  /** How a provisioning token's answer differs from what was asked: extra_permission, other_repo, long_life, no_expiry. */
  tokenMode?: string;
  /** A rate limit on the next N setup calls (rulesets and Actions), then answers as usual: `setupLimit`, or a secondary one with a 30 s wait. */
  setupLimited?: number;
  setupLimit?: Limited;
  /** ignore: a workflow-permissions change says done and changes nothing. */
  workflowWrite?: string;
  /** A new repository's state, over GitHub's defaults: Actions on, an initial commit, no rulesets. */
  fresh?: Partial<Repo>;
  /** ok, ignore (says done, changes nothing), forbidden. */
  disableActions?: string;
  /** ok, inactive, extra_bypass, drop_review, drop_update, drop_tags, forbidden. */
  ruleset?: string;
  /** Leaves the bypass list out of a ruleset's detail, as GitHub does for a token that can't see it. */
  hideBypass?: boolean;
  /** A status for these reads, if not 200. */
  actionsRead?: number;
  readRepo?: number;
  nextId?: number;
  /** A status for revoking a token, if not 204. The token then stays live. */
  revoke?: number;
  /**
   * How seeding the default `.gitignore` goes, by the merge App: forbidden (the write answers 403); race (someone else's
   * file lands between the read and the write, so the write answers 422); mint (the merge App's token is refused).
   */
  seed?: string;
};
/**
 * The agent-token App's side (M5 step 6), kept apart from everything above so specs running in parallel can't reset it:
 * each test registers a repository of its own, and its script and tokens are that repository's.
 * `mode` is how the answer differs from what was asked: wide (every repository), extra_permission, other_repo,
 * no_repositories, long_life (two hours), slow (answers after 200 ms), or gate (answers only once the test releases it
 * through `/agent-release`, having waited for it at `/gate-reached` (fake-github-gate.ts), so a test can do something while a mint is
 * under way without sleeping, or let the caller's own wait run out for a mint that gets no answer in time). `revoke` is a status for revoking, if not 204, and `mint` one
 * for the token request itself, if not 201.
 */
type AgentScript = {
  mode?: string; revoke?: number; pulls?: Record<string, Pull | null>; pullRead?: number | Limited | "flood"; mint?: number | Limited;
  /** The merge App's side (M5 step 7b). `mergeMint` is a status for its token request, if not 201, and `status` one for setting a commit status. */
  mergeMint?: number;
  /** A number fails the status call. "drop" answers 201 and sets nothing. "foreign" sets it as another App's, which the review rule doesn't count. */
  status?: number | string;
  /** A commit's checks, for the server's own read (M5 step 8): commit status states, and check runs as [status, conclusion]. `checksRead` is a status for that read, if not 200. */
  checks?: { statuses?: string[]; runs?: [string, string | null][] };
  checksRead?: number;
  /** A status for reading the repository itself, and with it its default branch, if not 200. */
  describe?: number;
  /** The default branch the agent-token and merge Apps are told, if not the repository's own. */
  defaultBranch?: string;
  /** How the merge call goes: ok; lost (merges, then answers 500); error (answers 500, merges nothing); refuse (405, as the rules would); moved (the head changes first, so 409); merged_by_other (someone merges another head first, so 200). */
  merge?: string;
  /** What comparing with the default branch says, whatever is there: a status such as "ahead", or a number for a failed read. */
  compare?: string | number | Limited;
  /** Commits the default branch holds. A merge adds the pull request's head. */
  has?: string[];
  /**
   * Branch heads of a repository Podster set up (issue 835, slice R4), by name, for `git/ref` reads and `git/refs`
   * creations. The default branch reads `c0…` unless named here. `refRead` is a status for every ref read, if not 200;
   * `refCreate` one for every creation, if not as the rules decide ("lost": made, then answered 500).
   */
  refs?: Record<string, string>;
  refRead?: number;
  refCreate?: number | "lost";
  /**
   * A promotion (issue 835, slice R5): `promotionOpen` is a status for opening its pull request, if not as GitHub
   * decides; `commits` holds each merge commit's parents, as `git/commits/{sha}` answers them, which a promotion's merge
   * adds to; `commitRead` a status for that read, if not 200.
   */
  promotionOpen?: number;
  commits?: Record<string, string[]>;
  commitRead?: number;
};
/**
 * Holds a call until the caller has given up on it, so "no answer in time" never rests on this side's clock beating the
 * caller's. It ends when the caller drops the request, or well after any caller's wait, and nobody reads what follows.
 */
const unanswered = (request: Request) => new Promise<void>((done) => {
  request.signal.addEventListener("abort", () => done());
  setTimeout(done, 60_000).unref?.();
});

const json = (body: unknown, status = 200) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const decode = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));

/** Which App signed a valid JWT for its own installation, or null. Each App's key and installation are its own. */
export function appJwtValid(bearer: string, installation: string): "provision" | "agent" | "merge" | null {
  const [header, claims, signature] = bearer.split(".");
  if (!header || !claims || !signature) return null;
  try {
    const { alg, typ } = decode(header);
    const { iss, iat, exp } = decode(claims);
    const now = Math.floor(Date.now() / 1000);
    const app = iss === String(FAKE_GITHUB.provisionAppId) && installation === String(FAKE_GITHUB.installationId) ? "provision"
      : iss === String(FAKE_GITHUB.agentAppId) && installation === String(FAKE_GITHUB.agentInstallationId) ? "agent"
      : iss === String(FAKE_GITHUB.mergeAppId) && installation === String(FAKE_GITHUB.mergeInstallationId) ? "merge" : null;
    if (alg !== "RS256" || typ !== "JWT" || !app) return null;
    if (typeof iat !== "number" || typeof exp !== "number" || exp - iat > 600 || iat > now || exp < now) return null;
    const key = app === "agent" ? agentPair.publicKey : app === "merge" ? mergePair.publicKey : publicKey;
    return createVerify("RSA-SHA256").update(`${header}.${claims}`).verify(key, Buffer.from(signature, "base64url")) ? app : null;
  } catch {
    return null;
  }
}

const repoView = (r: Repo) => {
  const settings = r.settings ?? ASKED;
  // GitHub shows merge settings only to a token that can read and write contents.
  const { allow_auto_merge, delete_branch_on_merge, ...always } = settings;
  return { id: r.id, name: r.name, full_name: `${FAKE_GITHUB.orgLogin}/${r.name}`, private: r.private, archived: r.archived, default_branch: r.defaultBranch, owner: { id: r.ownerId, login: FAKE_GITHUB.orgLogin }, description: "SECRET-DESCRIPTION", html_url: `https://github.com/${FAKE_GITHUB.orgLogin}/${r.name}`, ...always, ...(r.hideMergeSettings ? {} : { allow_auto_merge, delete_branch_on_merge }) };
};

/** A provisioning token's answer: what it may do, where, and until when, as GitHub gives them. */
const provisionTokenAnswer = (token: string, asked: any, narrowed: number[] | null, mode?: string) => {
  const permissions: Record<string, string> = { ...(asked?.permissions ?? { administration: "write", contents: "write", metadata: "read" }), ...(mode === "extra_permission" ? { contents: "write" } : {}) };
  const reach = narrowed && mode === "other_repo" ? [...narrowed, 1] : narrowed;
  const life = mode === "long_life" ? 7_200_000 : 3_600_000;
  return { token, ...(mode === "no_expiry" ? {} : { expires_at: new Date(Date.now() + life).toISOString() }), permissions, repository_selection: reach ? "selected" : "all", ...(reach ? { repositories: reach.map((id) => ({ id, name: `repo-${id}` })) } : {}) };
};

/**
 * A fresh stand-in with state of its own: repositories, tokens, scripts and the call log. Each Vitest project that
 * needs its calls kept apart builds one, so one spec file's resets and reads never meet another file's jobs. The
 * returned handler answers a request to GitHub or to the fake's control host, or returns null for any other host.
 */
export function createFakeGithub(): (request: Request) => Promise<Response | null> {
  /** Commit statuses set on a test's repository, and every call a merge App token made about it. */
  const statuses = new Map<number, { sha: string; state: string; context: string }[]>();
  const mergeCalls: { repo: number; method: string; path: string; permissions: Record<string, string>; status: number; body: unknown }[] = [];
  /** Every call the merge App's seeding token made at setup (the default `.gitignore`), kept apart from its merge-shaped calls. */
  const seedCalls: typeof mergeCalls = [];
  /**
   * Repositories as provisioning left them, for the merge job's readiness read-back (M5 step 7b): Actions off, the two
   * rulesets, an initial commit. Each is one test's own, with its own script, and apart from the provisioning spec's
   * repositories, tokens and call log, which that spec resets while others run.
   */
  type ReadyScript = { readRepo?: number; actionsRead?: number; hideBypass?: boolean; token?: number; workflowRead?: number; limited?: Limited; presenceRevoke?: number; hang?: boolean; gate?: boolean; rulesetWrite?: number; rulesetWritesOk?: number; rulesetCreate?: number; rulesetCreatesOk?: number; createGate?: boolean };
  const readyRepos = new Map<number, Repo & { script: ReadyScript }>();
  const readyTokens = new Map<string, number[]>();
  const readyIssued = new Set<string>();
  const readyReads: { repo: number; path: string; scope: number[] }[] = [];
  /**
   * Metadata-only tokens for the whole installation: they read any repository the installation reaches, by ID. Each
   * counts as live on the repository it was first used to ask about, until it's revoked, so a test sees one that wasn't.
   */
  const presenceTokens = new Map<string, number | null>();
  /** Revocations of presence tokens, by the repository each asked about, with the status each got. */
  const presenceRevokes: { repo: number | null; status: number }[] = [];
  const readyRulesets = (): Ruleset[] => [
    { id: 1, name: "podster-review", target: "branch", enforcement: "active", conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } }, bypass_actors: [], source_type: "Repository",
      // As GitHub reads it back (podsterdev/hello-world's `podster-review`, ruleset 27664140, 2026-12-12): what setup sent,
      // and GitHub's own defaults beside it.
      rules: [{ type: "pull_request", parameters: { required_approving_review_count: 0, dismiss_stale_reviews_on_push: false, require_code_owner_review: false, require_last_push_approval: false, required_review_thread_resolution: false,
          required_reviewers: [], allowed_merge_methods: ["merge", "squash", "rebase"], dismissal_restriction: { enabled: false, allowed_actors: [] }, require_extra_approval_for_unattributed_changes: true } },
        { type: "required_status_checks", parameters: { strict_required_status_checks_policy: false, required_status_checks: [{ context: "podster/review", integration_id: FAKE_GITHUB.mergeAppId }] } }] },
    { id: 2, name: "podster-update", target: "branch", enforcement: "active", conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } }, bypass_actors: [{ actor_id: FAKE_GITHUB.mergeAppId, actor_type: "Integration", bypass_mode: "always" }], source_type: "Repository",
      rules: [{ type: "update" }] },
    // F-6's three (ruling 130), as spike S1 read them back from GitHub on 2026-12-22: exactly as setup sent them.
    ...branchRulesets(),
  ];
  /** F-6's three rulesets as setup makes them, with the IDs a test's ready repository gives them (3 to 5 would clash with `podster-pr`). */
  function branchRulesets(): Ruleset[] {
    const mergeApp = [{ actor_id: FAKE_GITHUB.mergeAppId, actor_type: "Integration", bypass_mode: "always" }];
    return [
      { id: 6, name: "podster-branches", target: "branch", enforcement: "active", conditions: { ref_name: { include: ["~ALL"], exclude: ["refs/heads/podster/*"] } }, bypass_actors: mergeApp, source_type: "Repository",
        rules: [{ type: "creation" }, { type: "update" }, { type: "deletion" }, { type: "non_fast_forward" }] },
      { id: 7, name: "podster-tasks", target: "branch", enforcement: "active", conditions: { ref_name: { include: ["refs/heads/podster/*"], exclude: [] } }, bypass_actors: mergeApp, source_type: "Repository",
        rules: [{ type: "non_fast_forward" }, { type: "deletion" }] },
      { id: 8, name: "podster-tags", target: "tag", enforcement: "active", conditions: { ref_name: { include: ["~ALL"], exclude: [] } }, bypass_actors: [], source_type: "Repository",
        rules: [{ type: "creation" }, { type: "update" }, { type: "deletion" }] },
    ];
  }
  /**
   * Whether a branch ruleset covers branch `name` (spike R1, spike S2): its `include` names it as `refs/heads/<name>`, as
   * `~DEFAULT_BRANCH` when it is the default branch, by `~ALL`, or by an fnmatch pattern whose `*` doesn't match `/`; and
   * its `exclude` doesn't. A `tag` ruleset covers no branch.
   */
  function coversBranch(r: any, name: string, defaultBranch: string): boolean {
    if ((r.target ?? "branch") !== "branch") return false;
    const ref = `refs/heads/${name}`;
    const matches = (pattern: string) => {
      if (pattern === "~ALL") return true;
      if (pattern === "~DEFAULT_BRANCH") return name === defaultBranch;
      if (!pattern.includes("*")) return pattern === ref;
      return new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")}$`).test(ref);
    };
    const include: string[] = r.conditions?.ref_name?.include ?? [];
    const exclude: string[] = r.conditions?.ref_name?.exclude ?? [];
    return include.some(matches) && !exclude.some(matches);
  }
  /** Mints held by `mode: "gate"`, by repository, until a test releases them. */
  const gates = new Map<number, (() => void)[]>();
  /** Tests waiting for a call to reach a gate, by the gate's number: each is answered once one is held there. */
  const gateWatchers = new Map<number, (() => void)[]>();
  /**
   * A pull request of a test's repository, for the server's own read (M5 step 7a). `head_repo` and `base_repo` default to
   * the repository itself; `head_repo: null` is a fork that's gone. `as_number` answers with another number than asked.
   * `padding` makes the description that many bytes long. A null entry removes the pull request. `head_owner` is the login
   * of the head branch's owner, as `head=<owner>:<branch>` names it: the test organization's unless said (a fork's other).
   */
  type Pull = { head_sha: string; base_sha: string; base_ref?: string; head_ref?: string; head_owner?: string; head_repo?: number | null; base_repo?: number; state?: "open" | "closed"; merged?: boolean; merge_commit_sha?: string; merged_by?: number; as_number?: number; padding?: number; draft?: boolean };
  /**
   * An answer that doesn't end (`pullRead: "flood"`): 2 MB with no stated length, then nothing more until the caller gives
   * up. A reader that stops at its bound has its answer at once. One that reads to the end waits out its own time limit.
   */
  const FLOOD_CHUNK = 64 * 1024;
  const FLOOD_BYTES = 2 * 1024 * 1024;
  /** Every read an agent-token App token made, by repository: what it asked for and what the token could do. */
  const agentReads: { repo: number; path: string; permissions: Record<string, string>; status: number }[] = [];
  type AgentToken = { token: string; repo: number[] | "all"; permissions: Record<string, string>; asked: unknown; forRepo: number; app: "agent" | "merge" };
  const agentRepos = new Map<number, AgentScript>();
  const agentTokens: AgentToken[] = [];
  const agentLive = new Set<string>();
  /** `scope` is what the call's token could reach: the whole installation, or these repositories. */
  type Call = { method: string; path: string; body: unknown; auth: "app" | "token" | "bad" | "none"; scope?: "all" | number[] };

  let repos = new Map<number, Repo>();
  let tokens = new Map<string, "all" | number[]>();
  let calls: Call[] = [];
  let script: Script = {};
  /** The provisioning spec's script, where a local `script` hides it. */
  const provisioningScript = () => script;
  let nextId = 9000;
  let nextRuleset = 100;
  let creations = 0;

  /** Answers a request to GitHub or to the fake's control host, or returns null for any other host. */
  async function fakeGithub(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    if (url.hostname === "github-fake.example.com") {
      if (url.pathname === "/reset") {
        script = (await request.json()) as Script;
        repos = new Map();
        tokens = new Map();
        calls = [];
        creations = 0;
        nextId = script.nextId ?? nextId + 1000;
        return json({ ok: true });
      }
      if (url.pathname === "/script") {
        script = { ...script, ...((await request.json()) as Script) };
        return json({ ok: true });
      }
      if (url.pathname === "/edit") {
        const { id, patch } = (await request.json()) as { id: number; patch: Partial<Repo> };
        const repo = repos.get(id);
        if (repo) Object.assign(repo, patch);
        return json({ ok: !!repo });
      }
      if (url.pathname === "/agent-repo") {
        const { id, ...rest } = (await request.json()) as AgentScript & { id: number };
        const before = agentRepos.get(id) ?? {};
        agentRepos.set(id, { ...before, ...rest, pulls: { ...(before.pulls ?? {}), ...(rest.pulls ?? {}) } });
        return json({ ok: true });
      }
      if (url.pathname === "/ready-repo") {
        // Makes this test's repository as provisioning would have left it, or changes it: `actionsEnabled`, `archived`,
        // `rulesets` (none, no_update, extra_bypass, inactive, extra, ready, covering, fetch_merge, copy, copy_fetch_merge,
        // before_branch_rules, some_branch_rules, copy_before_branch_rules, too_many),
        // and a `script` for its reads.
        const { id, script: readyScript, rulesets, ...patch } = (await request.json()) as { id: number; script?: ReadyScript; rulesets?: string } & Partial<Repo>;
        const repo = readyRepos.get(id) ?? { id, name: `repo-${id}`, ownerId: FAKE_GITHUB.orgId, private: false, archived: false, actionsEnabled: false, hasCommit: true, defaultBranch: "main", rulesets: readyRulesets(), settings: { ...ASKED }, workflow: { ...READ_ONLY_WORKFLOWS }, script: {} };
        Object.assign(repo, patch);
        if (readyScript) repo.script = readyScript;
        if (rulesets) {
          const made = readyRulesets();
          if (rulesets === "none") repo.rulesets = [];
          // A link set up before F-6 (ruling 130): its two rulesets alone, or with only some of the three.
          if (rulesets === "before_branch_rules") repo.rulesets = made.slice(0, 2);
          if (rulesets === "some_branch_rules") repo.rulesets = [made[0], made[1], made[3]];
          if (rulesets === "no_update") repo.rulesets = [made[0]];
          // Nine: Podster's five and four someone else made, more than a read-back reads (ruling 130).
          if (rulesets === "too_many") repo.rulesets = [...made, ...[11, 12, 13, 14].map((id) => ({ ...made[1], id, name: `someone-elses-${id}` }))];
          if (rulesets === "inactive") repo.rulesets = [made[0], { ...made[1], enforcement: "disabled" }];
          if (rulesets === "extra_bypass") repo.rulesets = [made[0], { ...made[1], bypass_actors: [...(made[1].bypass_actors ?? []), { actor_id: 1, actor_type: "OrganizationAdmin", bypass_mode: "always" }] }];
          if (rulesets === "extra") repo.rulesets = [...made, { ...made[1], id: 3, name: "someone-elses" }];
          if (rulesets === "ready") repo.rulesets = made;
          // The update rule as GitHub reads it back with `update_allows_fetch_and_merge` on: anyone who may push could then
          // move the default branch by fetch-and-merge, so it isn't the rule setup made.
          const fetchMerge = { ...made[1], rules: [{ type: "update", parameters: { update_allows_fetch_and_merge: true } }] };
          if (rulesets === "fetch_merge") repo.rulesets = [made[0], fetchMerge];
          // A working copy's rulesets (issue 741, EXISTING-REPO.md section 4): `podster-update` on the default branch, as
          // GitHub reads it back with its default parameter, and `podster-pr` on `podster/pr/*`; no review ruleset.
          const pr: Ruleset = { id: 3, name: "podster-pr", target: "branch", enforcement: "active", conditions: { ref_name: { include: ["refs/heads/podster/pr/*"], exclude: [] } }, bypass_actors: made[1].bypass_actors, source_type: "Repository",
            rules: [{ type: "creation" }, { type: "update", parameters: { update_allows_fetch_and_merge: false } }, { type: "deletion" }] };
          if (rulesets === "copy") repo.rulesets = [{ ...made[1], rules: [{ type: "update", parameters: { update_allows_fetch_and_merge: false } }] }, pr, ...made.slice(2)];
          if (rulesets === "copy_before_branch_rules") repo.rulesets = [{ ...made[1], rules: [{ type: "update", parameters: { update_allows_fetch_and_merge: false } }] }, pr];
          if (rulesets === "copy_fetch_merge") repo.rulesets = [fetchMerge, pr, ...made.slice(2)];
          // Both extended to a separate Release branch named `release`, as slice R4's setup leaves them (spike R1).
          if (rulesets === "covering") {
            const include = { ref_name: { include: ["~DEFAULT_BRANCH", "refs/heads/release"], exclude: [] } };
            repo.rulesets = [{ ...made[0], conditions: include }, { ...made[1], conditions: include, rules: [{ type: "update" }, { type: "creation" }, { type: "deletion" }] }, ...made.slice(2)];
          }
        }
        readyRepos.set(id, repo);
        return json({ ok: true });
      }
      if (url.pathname === "/ready-repo-state") {
        const repo = readyRepos.get(Number(url.searchParams.get("repo")));
        return json({ rulesets: (repo?.rulesets ?? []).map((r) => ({ id: r.id, name: r.name })) });
      }
      if (url.pathname === "/ready-reads") {
        const repo = Number(url.searchParams.get("repo"));
        const presence = [...presenceTokens.entries()].filter(([token, about]) => about === repo && readyTokens.has(token)).length;
        return json({
          reads: readyReads.filter((r) => r.repo === repo).map(({ repo: _, ...r }) => r),
          live: [...readyTokens.values()].filter((scope) => scope.includes(repo)).length + presence,
          presence: { live: presence, revokes: presenceRevokes.filter((r) => r.repo === repo).map((r) => r.status) },
        });
      }
      if (url.pathname === "/merge-calls") {
        const repo = Number(url.searchParams.get("repo"));
        return json({ calls: mergeCalls.filter((c) => c.repo === repo).map(({ repo: _, ...c }) => c), seeds: seedCalls.filter((c) => c.repo === repo).map(({ repo: _, ...c }) => c), statuses: statuses.get(repo) ?? [], pulls: agentRepos.get(repo)?.pulls ?? {}, has: agentRepos.get(repo)?.has ?? [] });
      }
      if (url.pathname === "/agent-gate") {
        return json({ waiting: gates.get(Number(url.searchParams.get("repo")))?.length ?? 0 });
      }
      // A caller that waits here until a test releases the gate of that number, as a gated mint does.
      if (url.pathname === "/hold") {
        const id = Number(url.searchParams.get("repo"));
        const held = new Promise<void>((open) => gates.set(id, [...(gates.get(id) ?? []), open]));
        for (const told of gateWatchers.get(id)?.splice(0) ?? []) told();
        await held;
        return json({ held: true });
      }
      // Answers once a call is held at that gate: at once if one already is. A test waits on this, never on a timer.
      if (url.pathname === "/gate-reached") {
        const id = Number(url.searchParams.get("repo"));
        if (!gates.get(id)?.length) await new Promise<void>((told) => gateWatchers.set(id, [...(gateWatchers.get(id) ?? []), told]));
        return json({ held: true });
      }
      if (url.pathname === "/agent-release") {
        const { id } = (await request.json()) as { id: number };
        for (const open of gates.get(id)?.splice(0) ?? []) open();
        return json({ ok: true });
      }
      if (url.pathname === "/agent-reads") {
        const repo = Number(url.searchParams.get("repo"));
        return json(agentReads.filter((r) => r.repo === repo).map(({ repo: _, ...r }) => r));
      }
      if (url.pathname === "/agent-tokens") {
        const repo = Number(url.searchParams.get("repo"));
        return json(agentTokens.filter((t) => t.forRepo === repo).map(({ forRepo: _, app: __, ...t }) => ({ ...t, live: agentLive.has(t.token) })));
      }
      if (url.pathname === "/forget-calls") {
        calls = [];
        return json({ ok: true });
      }
      return json({ calls, repos: [...repos.values()], liveTokens: [...tokens.values()] });
    }
    if (url.hostname !== "api.github.com") return null;

    const text = request.method === "GET" ? "" : await request.text();
    const body = text ? JSON.parse(text) : null;
    const bearer = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
    // GitHub reads a percent-encoded path part as the name it encodes, as Podster sends every branch name (slice E7).
    const path = decodeURIComponent(url.pathname);
    // The provisioning App reading its own installation, by its JWT, before a repository's "gone" counts. Always healthy
    // here: this stand-in is shared by every spec file at once, so a test that wants the installation otherwise scripts it
    // in its own room (`test_installation_answer`), never here. Kept out of the provisioning spec's call log.
    const installationRoute = request.method === "GET" ? path.match(/^\/app\/installations\/(\d+)$/) : null;
    if (installationRoute) {
      const versionedRead = request.headers.get("x-github-api-version") === "2022-11-28" && request.headers.get("accept") === "application/vnd.github+json" && !!request.headers.get("user-agent");
      if (!versionedRead) return json({ message: "missing headers" }, 400);
      if (appJwtValid(bearer, installationRoute[1]) !== "provision") return json({ message: "Bad credentials" }, 401);
      return json({ id: Number(installationRoute[1]), app_id: FAKE_GITHUB.provisionAppId, suspended_at: null, account: { login: FAKE_GITHUB.orgLogin } });
    }
    const tokenRoute = path.match(/^\/app\/installations\/(\d+)\/access_tokens$/);
    const app = tokenRoute && bearer ? appJwtValid(bearer, tokenRoute[1]) : null;
    const auth: Call["auth"] = !bearer ? "none" : tokenRoute ? (app ? "app" : "bad") : tokens.has(bearer) ? "token" : "bad";
    const scope = tokens.get(bearer);
    // The agent-token App's calls are its own, apart from the provisioning tests' log.
    const agentCall = app === "agent" || app === "merge" || agentLive.has(bearer) || agentTokens.some((t) => t.token === bearer);
    // A read-back of one test's own repository, by the provisioning App, is that test's and not the provisioning spec's.
    const wantedIds: unknown = body?.repository_ids;
    const readyMint = !!tokenRoute && app === "provision" && Array.isArray(wantedIds) && wantedIds.length > 0 && wantedIds.every((id) => readyRepos.has(id as number));
    // A token for the whole installation that can only read metadata: the read-back asking whether a repository is there.
    const asked = body?.permissions && typeof body.permissions === "object" ? Object.entries(body.permissions) : [];
    const presenceMint = !!tokenRoute && app === "provision" && !Array.isArray(wantedIds) && asked.length === 1 && asked[0][0] === "metadata" && asked[0][1] === "read";
    const readyCall = readyMint || presenceMint || readyIssued.has(bearer);
    if (!agentCall && !readyCall) calls.push({ method: request.method, path, body, auth, ...(scope ? { scope } : {}) });
    const versioned = request.headers.get("x-github-api-version") === "2022-11-28" && request.headers.get("accept") === "application/vnd.github+json" && !!request.headers.get("user-agent");
    if (!versioned) return json({ message: "missing headers" }, 400);

    if (tokenRoute) {
      if (request.method !== "POST" || auth !== "app") return json({ message: "Bad credentials" }, 401);
      if (app === "agent" || app === "merge") return agentMint(body, app);
      if (presenceMint) {
        const token = `ghs_fake_${crypto.randomUUID().replaceAll("-", "")}`;
        // It reaches every repository the installation does, which `readyRoute` answers for by ID. Its scope is kept empty,
        // so it never counts as a live token on another test's repository while it's held.
        readyTokens.set(token, []);
        readyIssued.add(token);
        presenceTokens.set(token, null);
        return json({ ...provisionTokenAnswer(token, body, null), repository_selection: "all" }, 201);
      }
      if (readyMint) {
        const ids = wantedIds as number[];
        const refused = readyRepos.get(ids[0])?.script.token;
        if (refused && refused !== 201) return json({ message: "SECRET-PROVIDER-TEXT" }, refused);
        // GitHub won't narrow a token to a repository the installation no longer reaches.
        if (ids.some((id) => readyRepos.get(id)?.deleted)) return json({ message: "There is at least one repository that does not exist or is not accessible to the parent installation." }, 422);
        const token = `ghs_fake_${crypto.randomUUID().replaceAll("-", "")}`;
        readyTokens.set(token, ids);
        readyIssued.add(token);
        return json(provisionTokenAnswer(token, body, ids), 201);
      }
      if (typeof script.token === "object") return limitedAnswer(script.token);
      if (script.token && script.token !== 201) return json({ message: "SECRET-PROVIDER-TEXT" }, script.token);
      const token = `ghs_fake_${crypto.randomUUID().replaceAll("-", "")}`;
      // Narrowed to the repositories asked for, as GitHub does, or good for the whole installation.
      const wanted = Array.isArray(body?.repository_ids) ? (body.repository_ids as number[]) : null;
      if (wanted && wanted.some((id) => !repos.has(id))) return json({ message: "no such repository" }, 422);
      tokens.set(token, wanted ?? "all");
      return json(provisionTokenAnswer(token, body, wanted, script.tokenMode), 201);
    }
    if (agentLive.has(bearer) || agentTokens.some((t) => t.token === bearer)) return seedCall(request, path, bearer, body) ?? promotionCall(request, path, bearer, body, url) ?? agentRead(request, path, bearer) ?? mergeCall(request, path, bearer, body) ?? agentRevoke(request, path, bearer);
    if (readyIssued.has(bearer)) return readyRoute(request, path, bearer, body);
    if (auth !== "token" || !scope) return json({ message: "Bad credentials" }, 401);
    // A token revokes itself, and is refused from then on.
    if (path === "/installation/token" && request.method === "DELETE") {
      if (script.revoke && script.revoke !== 204) return json({ message: "no" }, script.revoke);
      tokens.delete(bearer);
      return json(null, 204);
    }
    // Nothing else Podster does deletes anything. A test fails if one of these is ever seen.
    if (request.method === "DELETE" || request.method === "PATCH") return json({ message: "not here" }, 405);

    const creating = path.match(/^\/orgs\/([^/]+)\/repos$/);
    if (creating && request.method === "POST") {
      if (creating[1] !== FAKE_GITHUB.orgLogin) return json({ message: "Not Found" }, 404);
      // A token narrowed to repositories can't make one.
      if (scope !== "all") return json({ message: "Resource not accessible by integration" }, 403);
      const modes = script.create ?? ["ok"];
      const mode = modes[Math.min(creations, modes.length - 1)];
      creations += 1;
      if (mode === "forbidden") return json({ message: "SECRET-PROVIDER-TEXT" }, 403);
      if (mode === "limited") return limitedAnswer({ kind: "primary", seconds: 90 });
      if (mode === "secondary") return limitedAnswer({ kind: "secondary" });
      if (mode === "taken" || [...repos.values()].some((r) => r.name === body?.name)) return json({ message: "Repository creation failed.", errors: [{ resource: "Repository", code: "custom", field: "name", message: "name already exists on this account" }] }, 422);
      if (mode === "error500") return json({ message: "SECRET-PROVIDER-TEXT" }, 500);
      // Each setting takes what the call asked for, or GitHub's default for one it left out.
      const settings = Object.fromEntries(Object.entries(GITHUB_DEFAULTS).map(([name, value]) => [name, typeof body?.[name] === "boolean" ? body[name] : value])) as Settings;
      const repo: Repo = { id: nextId++, name: body?.name, ownerId: mode === "wrong_owner" ? 1 : FAKE_GITHUB.orgId, private: body?.private === true, archived: false, actionsEnabled: true, hasCommit: body?.auto_init === true, defaultBranch: "main", rulesets: [], settings, workflow: { ...READ_ONLY_WORKFLOWS }, ...(script.fresh ?? {}) };
      repo.rulesets = structuredClone(repo.rulesets);
      repos.set(repo.id, repo);
      if (mode === "lost") return json({ message: "SECRET-PROVIDER-TEXT" }, 500);
      if (mode === "hang") await unanswered(request);
      if (mode === "no_id") return json({ name: repo.name }, 201);
      return json(repoView(repo), 201);
    }

    const scoped = path.match(/^\/repositories\/(\d+)(\/.*)?$/);
    const repo = scoped ? repos.get(Number(scoped[1])) : undefined;
    if (!scoped || !repo) return json({ message: "Not Found" }, 404);
    // A narrowed token sees only its own repositories.
    if (scope !== "all" && !scope.includes(repo.id)) return json({ message: "Not Found" }, 404);
    const rest = scoped[2] ?? "";
    if (rest === "" && request.method === "GET") return script.readRepo ? json({ message: "SECRET-PROVIDER-TEXT" }, script.readRepo) : json(repoView(repo));
    if (rest === `/branches/${repo.defaultBranch}` && request.method === "GET") return repo.hasCommit ? json({ name: repo.defaultBranch, commit: { sha: "c0".repeat(20) } }) : json({ message: "Branch not found" }, 404);
    if (rest === "/actions/permissions" && request.method === "GET") return script.actionsRead ? json({ message: "no" }, script.actionsRead) : json({ enabled: repo.actionsEnabled });
    if (rest === "/actions/permissions/workflow" && request.method === "GET") return json(repo.workflow ?? READ_ONLY_WORKFLOWS);
    if (request.method !== "GET" && (script.setupLimited ?? 0) > 0) {
      script.setupLimited = (script.setupLimited ?? 0) - 1;
      return limitedAnswer(script.setupLimit ?? { kind: "secondary", seconds: 30 });
    }
    if (rest === "/actions/permissions/workflow" && request.method === "PUT") {
      if (script.workflowWrite !== "ignore") repo.workflow = { default_workflow_permissions: body?.default_workflow_permissions, can_approve_pull_request_reviews: body?.can_approve_pull_request_reviews };
      return json(null, 204);
    }
    if (rest === "/actions/permissions" && request.method === "PUT") {
      if (script.disableActions === "forbidden") return json({ message: "no" }, 403);
      if (script.disableActions !== "ignore") repo.actionsEnabled = body?.enabled !== false;
      return json(null, 204);
    }
    if (rest === "/rulesets" && request.method === "GET") return json(repo.rulesets.map((r) => ({ id: r.id, name: r.name, source_type: r.source_type })));
    if (rest === "/rulesets" && request.method === "POST") {
      const mode = script.ruleset ?? "ok";
      if (mode === "forbidden") return json({ message: "no" }, 403);
      const isReview = (body?.rules ?? []).some((r: any) => r.type === "pull_request");
      const made: Ruleset = { id: nextRuleset++, name: body?.name, target: body?.target, enforcement: mode === "inactive" ? "disabled" : body?.enforcement, conditions: body?.conditions, bypass_actors: [...(body?.bypass_actors ?? []), ...(mode === "extra_bypass" && !isReview ? [{ actor_id: 1, actor_type: "OrganizationAdmin", bypass_mode: "always" }] : [])], rules: body?.rules, source_type: "Repository" };
      if (!(mode === "drop_review" && isReview) && !(mode === "drop_update" && !isReview) && !(mode === "drop_tags" && body?.target === "tag")) repo.rulesets.push(made);
      return json(made, 201);
    }
    const one = rest.match(/^\/rulesets\/(\d+)$/);
    if (one && request.method === "GET") {
      const found = repo.rulesets.find((r) => r.id === Number(one[1]));
      if (!found) return json({ message: "Not Found" }, 404);
      const { bypass_actors, ...visible } = found;
      return json(script.hideBypass ? visible : found);
    }
    return json({ message: "Not Found" }, 404);
  }

  /** A token request from the agent-token App, answered as GitHub does: the permissions and repositories it granted. */
  async function agentMint(body: any, app: "agent" | "merge"): Promise<Response> {
    const wanted = Array.isArray(body?.repository_ids) ? (body.repository_ids as number[]) : null;
    // A repository the provisioning spec made: the merge App seeds its default `.gitignore` at setup.
    if (app === "merge" && wanted?.length === 1 && !agentRepos.has(wanted[0]) && repos.has(wanted[0]) && provisioningScript().seed === "mint") return json({ message: "SECRET-PROVIDER-TEXT" }, 403);
    const script = wanted?.length === 1 ? (agentRepos.get(wanted[0]) ?? (app === "merge" && repos.has(wanted[0]) ? {} : undefined)) : undefined;
    if (!wanted || !script) return json({ message: "no such repository" }, 422);
    const mode = script.mode ?? "ok";
    // The gate first, so a test can change how this mint answers while it waits there.
    if (mode === "gate") {
      const held = new Promise<void>((open) => gates.set(wanted[0], [...(gates.get(wanted[0]) ?? []), open]));
      // Tells a test waiting at `/gate-reached` that this mint is held, so it never polls `/agent-gate`.
      for (const told of gateWatchers.get(wanted[0])?.splice(0) ?? []) told();
      await held;
    }
    const now = agentRepos.get(wanted[0]) ?? script;
    const refused = app === "merge" ? now.mergeMint : now.mint;
    if (typeof refused === "object") return limitedAnswer(refused);
    if (refused && refused !== 201) return json({ message: "SECRET-PROVIDER-TEXT" }, refused);
    if (mode === "slow") await new Promise((resolve) => setTimeout(resolve, 200));
    const token = `ghs_fake_${crypto.randomUUID().replaceAll("-", "")}`;
    const permissions: Record<string, string> = { ...(body?.permissions ?? {}), ...(mode === "extra_permission" ? { administration: "write" } : {}) };
    const scope: number[] | "all" = mode === "wide" ? "all" : mode === "other_repo" ? [...wanted, 1] : wanted;
    agentLive.add(token);
    agentTokens.push({ token, repo: scope, permissions, asked: body, forRepo: wanted[0], app });
    const life = mode === "long_life" ? 7_200_000 : 3_600_000;
    const repositories = mode === "no_repositories" || scope === "all" ? undefined : scope.map((id) => ({ id, name: `repo-${id}` }));
    return json({ token, expires_at: new Date(Date.now() + life).toISOString(), permissions, repository_selection: scope === "all" ? "all" : "selected", ...(repositories ? { repositories } : {}) }, 201);
  }

  /**
   * The merge App reading or writing a file of a repository the provisioning spec made, as GitHub's contents API answers:
   * the file's text as base64, `404` for none, and a write without a `sha` refused (`422`) where a file is already there.
   * Once any ruleset is on, a write to the default branch is refused (`409`), as the rules refuse it. Each call is logged
   * under `seeds`, apart from the merge App's merge-shaped calls. Null for anything else.
   */
  function seedCall(request: Request, path: string, bearer: string, body: any): Response | null {
    const asked = path.match(/^\/repositories\/(\d+)\/contents\/(.+)$/);
    const held = agentTokens.find((t) => t.token === bearer);
    const repo = asked ? repos.get(Number(asked[1])) : undefined;
    if (!asked || !repo || agentRepos.has(repo.id) || !held || !agentLive.has(bearer)) return null;
    const answer = (payload: unknown, status = 200) => {
      seedCalls.push({ repo: repo.id, method: request.method, path, permissions: held.permissions, status, body });
      return json(payload, status);
    };
    const reaches = held.repo === "all" || held.repo.includes(repo.id);
    if (!reaches || held.app !== "merge" || !held.permissions.contents) return answer({ message: "Resource not accessible by integration" }, 403);
    const name = decodeURIComponent(asked[2]);
    const files = (repo.files ??= {});
    if (request.method === "GET") {
      const text = files[name];
      return text === undefined ? answer({ message: "Not Found" }, 404) : answer({ type: "file", path: name, sha: "f1".repeat(20), content: Buffer.from(text).toString("base64") });
    }
    if (request.method !== "PUT") return answer({ message: "not here" }, 405);
    if (held.permissions.contents !== "write") return answer({ message: "Resource not accessible by integration" }, 403);
    if (repo.rulesets.length > 0) return answer({ message: "Repository rule violations found" }, 409);
    if (script.seed === "forbidden") return answer({ message: "SECRET-PROVIDER-TEXT" }, 403);
    if (script.seed === "race") files[name] = "someone-elses\n";
    if (files[name] !== undefined) return answer({ message: "Invalid request.\n\n\"sha\" wasn't supplied." }, 422);
    files[name] = Buffer.from(String(body?.content ?? ""), "base64").toString("utf8");
    return answer({ content: { path: name, sha: "f2".repeat(20) }, commit: { sha: "c1".repeat(20), message: body?.message } }, 201);
  }

  /** Promotion merges made so far, for each one's own merge commit. */
  let promotionMerges = 0;
  /**
   * A promotion's pull request and a commit's parents (issue 835, slice R5), on a repository Podster set up, as spike R1
   * saw GitHub answer: listing open pull requests, opening one between two branches that exist (422 when one is open for the
   * same pair, or the head has nothing new), and reading a commit's parents. Opening needs pull requests write. Null for
   * anything else.
   */
  function promotionCall(request: Request, path: string, bearer: string, body: any, url: URL): Response | null {
    const listing = path.match(/^\/repositories\/(\d+)\/pulls$/);
    const reading = request.method === "GET" ? path.match(/^\/repositories\/(\d+)\/git\/commits\/([0-9a-f]+)$/) : null;
    const asked = listing ?? reading;
    const held = agentTokens.find((t) => t.token === bearer);
    if (!asked || !held || !agentLive.has(bearer) || !readyRepos.has(Number(asked[1]))) return null;
    const repo = Number(asked[1]);
    const answer = (payload: unknown, status = 200) => {
      mergeCalls.push({ repo, method: request.method, path, permissions: held.permissions, status, body });
      return json(payload, status);
    };
    const reaches = held.repo === "all" || held.repo.includes(repo);
    if (!reaches) return answer({ message: "Resource not accessible by integration" }, 403);
    const script = agentRepos.get(repo) ?? {};
    if (reading) {
      if (!held.permissions.contents) return answer({ message: "Resource not accessible by integration" }, 403);
      if (script.commitRead && script.commitRead !== 200) return answer({ message: "SECRET-PROVIDER-TEXT" }, script.commitRead);
      const parents = script.commits?.[reading[2]];
      return parents ? answer({ sha: reading[2], message: "SECRET-COMMIT-MESSAGE", parents: parents.map((sha) => ({ sha })) }) : answer({ message: "Not Found" }, 404);
    }
    const ready = readyRepos.get(repo)!;
    const headOf = (name: string) => script.refs?.[name] ?? (name === ready.defaultBranch ? "c0".repeat(20) : undefined);
    const view = (number: string, pull: Pull) => ({
      number: Number(number), state: pull.state ?? (pull.merged ? "closed" : "open"), title: "SECRET-PR-TITLE", user: { login: "SECRET-AUTHOR" },
      head: { ref: pull.head_ref ?? "SECRET-HEAD-BRANCH", sha: pull.head_sha, repo: { id: pull.head_repo === undefined ? repo : pull.head_repo } },
      base: { ref: pull.base_ref ?? "main", sha: pull.base_sha, repo: { id: pull.base_repo ?? repo } },
    });
    if (!held.permissions.pull_requests) return answer({ message: "Resource not accessible by integration" }, 403);
    if (request.method === "GET") {
      // As GitHub lists them: open, newest first, filtered by `base` and by `head` as `<owner>:<branch>`, one page of
      // `per_page` (30 unless asked). A `head` without an owner filters nothing, as GitHub ignores it; with one, both the
      // owner and the branch must match.
      const base = url.searchParams.get("base");
      const named = url.searchParams.get("head")?.match(/^([^:]+):(.+)$/) ?? null;
      const head = named ? { owner: named[1], branch: named[2] } : null;
      const perPage = Number(url.searchParams.get("per_page") ?? 30);
      const open = Object.entries(script.pulls ?? {})
        .filter(([, pull]) => pull && (pull.state ?? (pull.merged ? "closed" : "open")) === "open")
        .filter(([, pull]) => (base === null || (pull!.base_ref ?? "main") === base) && (head === null || (pull!.head_ref === head.branch && (pull!.head_owner ?? FAKE_GITHUB.orgLogin) === head.owner)))
        .sort(([a], [b]) => Number(b) - Number(a))
        .slice(0, perPage);
      return answer(open.map(([number, pull]) => view(number, pull!)));
    }
    if (request.method !== "POST" || held.permissions.pull_requests !== "write") return answer({ message: "Resource not accessible by integration" }, 403);
    if (script.promotionOpen && script.promotionOpen !== 201) return answer({ message: "SECRET-PROVIDER-TEXT" }, script.promotionOpen);
    const [base, head] = [String(body?.base ?? ""), String(body?.head ?? "")];
    const [baseSha, headSha] = [headOf(base), headOf(head)];
    if (!baseSha || !headSha) return answer({ message: "Validation Failed" }, 422);
    const taken = Object.values(script.pulls ?? {}).some((pull) => pull && (pull.state ?? (pull.merged ? "closed" : "open")) === "open" && pull.base_ref === base && pull.head_ref === head && (pull.head_owner ?? FAKE_GITHUB.orgLogin) === FAKE_GITHUB.orgLogin);
    if (taken || baseSha === headSha) return answer({ message: "Validation Failed" }, 422);
    const number = String(100 + Object.keys(script.pulls ?? {}).length);
    const pull: Pull = { head_sha: headSha, base_sha: baseSha, base_ref: base, head_ref: head };
    agentRepos.set(repo, { ...script, pulls: { ...(script.pulls ?? {}), [number]: pull } });
    return answer(view(number, pull), 201);
  }

  /** An agent token revoking itself. One already revoked is refused, as GitHub refuses a token it no longer knows. */
  function agentRevoke(request: Request, path: string, bearer: string): Response {
    if (!agentLive.has(bearer)) return json({ message: "Bad credentials" }, 401);
    if (path !== "/installation/token" || request.method !== "DELETE") return json({ message: "not here" }, 405);
    const repo = agentTokens.find((t) => t.token === bearer)?.forRepo;
    const status = (repo !== undefined ? agentRepos.get(repo)?.revoke : undefined) ?? 204;
    if (status !== 204) return json({ message: "no" }, status);
    agentLive.delete(bearer);
    return json(null, 204);
  }

  /**
   * A live agent-token App token reading a pull request, as GitHub answers: only for a repository the token reaches, and
   * only with pull requests readable. The answer carries a title, a body, branch names and an author, none of which
   * Podster may keep or log. Null for anything that isn't such a read.
   */
  function agentRead(request: Request, path: string, bearer: string): Response | null {
    const asked = path.match(/^\/repositories\/(\d+)\/pulls\/(\d+)$/);
    const held = agentTokens.find((t) => t.token === bearer);
    if (!asked || request.method !== "GET" || !held || !agentLive.has(bearer)) return null;
    const repo = Number(asked[1]);
    const answer = (body: unknown, status = 200) => {
      agentReads.push({ repo, path, permissions: held.permissions, status });
      return json(body, status);
    };
    const reaches = held.repo === "all" || held.repo.includes(repo);
    if (!reaches || !held.permissions.pull_requests) return answer({ message: "Resource not accessible by integration" }, 403);
    const script = agentRepos.get(repo);
    if (script?.pullRead === "flood") {
      agentReads.push({ repo, path, permissions: held.permissions, status: 200 });
      const chunk = new Uint8Array(FLOOD_CHUNK).fill(0x20);
      let sent = 0;
      return new Response(new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (sent >= FLOOD_BYTES) return unanswered(request);
          controller.enqueue(sent === 0 ? new TextEncoder().encode("{") : chunk);
          sent += sent === 0 ? 1 : chunk.length;
        },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (typeof script?.pullRead === "object") {
      agentReads.push({ repo, path, permissions: held.permissions, status: script.pullRead.kind === "429" ? 429 : 403 });
      return limitedAnswer(script.pullRead);
    }
    if (script?.pullRead && script.pullRead !== 200) return answer({ message: "SECRET-PROVIDER-TEXT" }, script.pullRead);
    const pull = script?.pulls?.[asked[2]];
    if (!pull) return answer({ message: "Not Found" }, 404);
    const side = (id: number | null) => (id === null ? null : { id, name: "SECRET-REPO-NAME", full_name: "SECRET-OWNER/SECRET-REPO-NAME", default_branch: script?.defaultBranch ?? repos.get(repo)?.defaultBranch ?? readyRepos.get(repo)?.defaultBranch ?? "main" });
    const merged = pull.merged === true;
    return answer({
      number: pull.as_number ?? Number(asked[2]),
      state: pull.state ?? (merged ? "closed" : "open"),
      merged,
      draft: pull.draft === true,
      merge_commit_sha: merged ? (pull.merge_commit_sha ?? null) : null,
      merged_by: merged && pull.merged_by ? { id: pull.merged_by, login: "SECRET-MERGER" } : null,
      title: "SECRET-PR-TITLE",
      body: `SECRET-PR-BODY${"x".repeat(pull.padding ?? 0)}`,
      user: { id: 31337, login: "SECRET-AUTHOR" },
      labels: [{ name: "SECRET-LABEL" }],
      head: { ref: pull.head_ref ?? "SECRET-HEAD-BRANCH", label: "SECRET-OWNER:SECRET-HEAD-BRANCH", sha: pull.head_sha, repo: side(pull.head_repo === undefined ? repo : pull.head_repo) },
      base: { ref: pull.base_ref ?? "main", sha: pull.base_sha, repo: side(pull.base_repo ?? repo) },
    });
  }

  /** The provisioning App reading back one test's own repository, with a token narrowed to it. */
  async function readyRoute(request: Request, path: string, bearer: string, body: any): Promise<Response> {
    const scope = readyTokens.get(bearer);
    if (!scope) return json({ message: "Bad credentials" }, 401);
    if (path === "/installation/token" && request.method === "DELETE") {
      if (presenceTokens.has(bearer)) {
        const about = presenceTokens.get(bearer) ?? null;
        const script = about === null ? undefined : readyRepos.get(about)?.script;
        // `presenceRevoke` fails this many revocations of a presence token, then they go through.
        if (script?.presenceRevoke) {
          script.presenceRevoke -= 1;
          presenceRevokes.push({ repo: about, status: 500 });
          return json({ message: "SECRET-PROVIDER-TEXT" }, 500);
        }
        presenceRevokes.push({ repo: about, status: 204 });
      }
      readyTokens.delete(bearer);
      return json(null, 204);
    }
    const scoped = path.match(/^\/repositories\/(\d+)(\/.*)?$/);
    const repo = scoped ? readyRepos.get(Number(scoped[1])) : undefined;
    // A ruleset rewritten whole, by its ID (issue 835, slice R4: covering a Release branch), as GitHub's "Update a
    // repository ruleset" answers. The provisioning App's token alone gets here. Anything else that isn't a read is a bug.
    const rewriting = request.method === "PUT" && scoped && repo && scope.includes(repo.id) ? (scoped[2] ?? "").match(/^\/rulesets\/(\d+)$/) : null;
    if (rewriting && repo) {
      readyReads.push({ repo: repo.id, path: `PUT ${path}`, scope });
      // `rulesetWrite` fails every rewrite with that status, or, with `rulesetWritesOk`, only once that many have gone through.
      if (repo.script.rulesetWrite) {
        if ((repo.script.rulesetWritesOk ?? 0) <= 0) return json({ message: "SECRET-PROVIDER-TEXT" }, repo.script.rulesetWrite);
        repo.script.rulesetWritesOk = (repo.script.rulesetWritesOk ?? 0) - 1;
      }
      const at = repo.rulesets.findIndex((r) => r.id === Number(rewriting[1]));
      if (at < 0) return json({ message: "Not Found" }, 404);
      repo.rulesets[at] = { id: repo.rulesets[at].id, source_type: repo.rulesets[at].source_type, name: body?.name, target: body?.target, enforcement: body?.enforcement, conditions: body?.conditions, bypass_actors: body?.bypass_actors ?? [], rules: body?.rules };
      return json(repo.rulesets[at]);
    }
    // A ruleset created (F-6's backfill, ruling 130), as GitHub's "Create a repository ruleset" answers, with the provisioning
    // App's narrowed token. `rulesetCreate` fails every creation with that status, or, with `rulesetCreatesOk`, only once
    // that many have gone through.
    const creating = request.method === "POST" && scoped && repo && scope.includes(repo.id) && scoped[2] === "/rulesets";
    if (creating && repo) {
      readyReads.push({ repo: repo.id, path: `POST ${path}`, scope });
      // `createGate`: the first creation waits at the gate of the repository's ID until a test releases it.
      if (repo.script.createGate) {
        repo.script.createGate = false;
        const held = new Promise<void>((open) => gates.set(repo.id, [...(gates.get(repo.id) ?? []), open]));
        for (const told of gateWatchers.get(repo.id)?.splice(0) ?? []) told();
        await held;
      }
      if (repo.script.rulesetCreate) {
        if ((repo.script.rulesetCreatesOk ?? 0) <= 0) return json({ message: "SECRET-PROVIDER-TEXT" }, repo.script.rulesetCreate);
        repo.script.rulesetCreatesOk = (repo.script.rulesetCreatesOk ?? 0) - 1;
      }
      const made: Ruleset = { id: 100 + repo.rulesets.length + Math.max(0, ...repo.rulesets.map((r) => r.id)), name: body?.name, target: body?.target, enforcement: body?.enforcement, conditions: body?.conditions, bypass_actors: body?.bypass_actors ?? [], rules: body?.rules, source_type: "Repository" };
      repo.rulesets.push(made);
      return json(made, 201);
    }
    if (request.method !== "GET") return json({ message: "not here" }, 405);
    if (presenceTokens.has(bearer) && presenceTokens.get(bearer) === null && repo) presenceTokens.set(bearer, repo.id);
    if (repo?.deleted) {
      readyReads.push({ repo: repo.id, path, scope });
      return json({ message: "Not Found" }, 404);
    }
    // The presence check reads the repository itself by ID, and nothing else.
    if (presenceTokens.has(bearer)) {
      if (!repo || scoped?.[2]) return json({ message: "Not Found" }, 404);
      readyReads.push({ repo: repo.id, path, scope });
      return json(repoView(repo));
    }
    if (!scoped || !repo || !scope.includes(repo.id)) return json({ message: "Not Found" }, 404);
    readyReads.push({ repo: repo.id, path, scope });
    if (repo.script.limited) return limitedAnswer(repo.script.limited);
    const rest = scoped[2] ?? "";
    // `hang`: the repository's own read never answers, so the caller's wait runs out.
    if (rest === "" && repo.script.hang) await unanswered(request);
    // `gate`: the repository's own read waits at the gate of the repository's ID until a test releases it.
    if (rest === "" && repo.script.gate) {
      const held = new Promise<void>((open) => gates.set(repo.id, [...(gates.get(repo.id) ?? []), open]));
      for (const told of gateWatchers.get(repo.id)?.splice(0) ?? []) told();
      await held;
    }
    if (rest === "") return repo.script.readRepo ? json({ message: "SECRET-PROVIDER-TEXT" }, repo.script.readRepo) : json(repoView(repo));
    if (rest === "/actions/permissions/workflow") return repo.script.workflowRead ? json({ message: "no" }, repo.script.workflowRead) : json(repo.workflow ?? READ_ONLY_WORKFLOWS);
    if (rest === `/branches/${repo.defaultBranch}`) return repo.hasCommit ? json({ name: repo.defaultBranch, commit: { sha: "c0".repeat(20) } }) : json({ message: "Branch not found" }, 404);
    if (rest === "/actions/permissions") return repo.script.actionsRead ? json({ message: "no" }, repo.script.actionsRead) : json({ enabled: repo.actionsEnabled });
    if (rest.startsWith("/rulesets") && rest.replace(/\?.*$/, "") === "/rulesets") return json(repo.rulesets.map((r) => ({ id: r.id, name: r.name, source_type: r.source_type })));
    const one = rest.match(/^\/rulesets\/(\d+)$/);
    const found = one ? repo.rulesets.find((r) => r.id === Number(one[1])) : undefined;
    if (!found) return json({ message: "Not Found" }, 404);
    const { bypass_actors: _, ...visible } = found;
    return json(repo.script.hideBypass ? visible : found);
  }

  /**
   * A live token setting a commit status, merging a pull request or comparing with the default branch (M5 step 7b), as
   * GitHub answers with the two rulesets in place: only the merge App's token merges, only a commit that App marked, and
   * only while the pull request's head is the commit named. A second merge call on a merged pull request answers 200
   * again, as GitHub's does. Null for anything else.
   */
  function mergeCall(request: Request, path: string, bearer: string, body: any): Response | null {
    const held = agentTokens.find((t) => t.token === bearer);
    const marking = path.match(/^\/repositories\/(\d+)\/statuses\/([0-9a-f]+)$/);
    const merging = path.match(/^\/repositories\/(\d+)\/pulls\/(\d+)\/merge$/);
    const comparing = path.match(/^\/repositories\/(\d+)\/compare\/([^.]+)\.\.\.([0-9a-f]+)$/);
    const describing = request.method === "GET" ? path.match(/^\/repositories\/(\d+)$/) : null;
    const pushing = path.match(/^\/repositories\/(\d+)\/(contents\/.+|git\/refs\/heads\/.+)$/);
    const checking = request.method === "GET" ? path.match(/^\/repositories\/(\d+)\/commits\/([0-9a-f]+)\/(status|check-runs)$/) : null;
    // A branch's head, and a new branch, on a repository Podster set up (issue 835, slice R4). Only for one `/ready-repo`
    // made, whose rulesets decide a creation as spike R1 saw GitHub decide it.
    const refReading = request.method === "GET" ? path.match(/^\/repositories\/(\d+)\/git\/ref\/heads\/(.+)$/) : null;
    const refMaking = request.method === "POST" ? path.match(/^\/repositories\/(\d+)\/git\/refs$/) : null;
    const refAsked = (refReading ?? refMaking) && readyRepos.has(Number((refReading ?? refMaking)![1])) ? (refReading ?? refMaking) : null;
    const asked = marking ?? merging ?? comparing ?? describing ?? pushing ?? checking ?? refAsked;
    if (!asked || !held || !agentLive.has(bearer)) return null;
    const repo = Number(asked[1]);
    const answer = (payload: unknown, status = 200) => {
      mergeCalls.push({ repo, method: request.method, path, permissions: held.permissions, status, body });
      return json(payload, status);
    };
    const denied = () => answer({ message: "Resource not accessible by integration" }, 403);
    const reaches = held.repo === "all" || held.repo.includes(repo);
    if (!reaches) return denied();
    const script = agentRepos.get(repo) ?? {};
    const defaultBranch = script.defaultBranch ?? repos.get(repo)?.defaultBranch ?? readyRepos.get(repo)?.defaultBranch ?? "main";
    // The repository itself, for its default branch. Not counted among the calls a test lists.
    if (describing) return script.describe && script.describe !== 200 ? json({ message: "SECRET-PROVIDER-TEXT" }, script.describe) : json({ id: repo, default_branch: defaultBranch, description: "SECRET-DESCRIPTION" });
    // A commit's statuses or check runs, for a token that may read them. Their names and text are theirs, and Podster keeps none.
    if (checking) {
      const needs = checking[3] === "status" ? "statuses" : "checks";
      if (!held.permissions[needs]) return denied();
      if (script.checksRead && script.checksRead !== 200) return answer({ message: "SECRET-PROVIDER-TEXT" }, script.checksRead);
      if (checking[3] === "status") return answer({ state: "SECRET-COMBINED", statuses: (script.checks?.statuses ?? []).map((state) => ({ state, context: "SECRET-CHECK-CONTEXT", description: "SECRET-CHECK-TEXT", target_url: "https://secret.example/SECRET-URL" })) });
      return answer({ total_count: script.checks?.runs?.length ?? 0, check_runs: (script.checks?.runs ?? []).map(([status, conclusion]) => ({ status, conclusion, name: "SECRET-CHECK-NAME", output: { title: "SECRET-CHECK-TITLE" } })) });
    }
    // Deleting a branch of a repository Podster set up (spike R1): refused where an active ruleset covering it has
    // `deletion` and the token isn't a bypass actor, else deleted.
    const refDeleting = request.method === "DELETE" ? path.match(/^\/repositories\/(\d+)\/git\/refs\/heads\/(.+)$/) : null;
    if (refDeleting && readyRepos.has(repo)) {
      const ready = readyRepos.get(repo)!;
      const name = refDeleting[2];
      const refs = { ...(script.refs ?? {}) };
      if (!refs[name]) return answer({ message: "Reference does not exist" }, 422);
      if (held.permissions.contents !== "write") return denied();
      const guarded = ready.rulesets.some((r: any) => r.enforcement === "active" && (r.rules ?? []).some((rule: any) => rule.type === "deletion")
        && coversBranch(r, name, ready.defaultBranch)
        && !(held.app === "merge" && (r.bypass_actors ?? []).some((a: any) => a.actor_id === FAKE_GITHUB.mergeAppId && a.actor_type === "Integration")));
      if (guarded) return answer({ message: "Cannot delete this branch" }, 422);
      delete refs[name];
      agentRepos.set(repo, { ...script, refs });
      return answer(null, 204);
    }
    if (refAsked) {
      const ready = readyRepos.get(repo)!;
      const refs = script.refs ?? {};
      const headOf = (name: string) => refs[name] ?? (name === ready.defaultBranch ? "c0".repeat(20) : undefined);
      if (!held.permissions.contents) return denied();
      if (refReading) {
        if (script.refRead && script.refRead !== 200) return answer({ message: "SECRET-PROVIDER-TEXT" }, script.refRead);
        const sha = headOf(refReading[2]);
        return sha ? answer({ ref: `refs/heads/${refReading[2]}`, node_id: "SECRET-NODE", object: { type: "commit", sha } }) : answer({ message: "Not Found" }, 404);
      }
      if (held.permissions.contents !== "write") return denied();
      const name = String(body?.ref ?? "").replace(/^refs\/heads\//, "");
      const sha = String(body?.sha ?? "");
      if (typeof script.refCreate === "number") return answer({ message: "SECRET-PROVIDER-TEXT" }, script.refCreate);
      if (headOf(name)) return answer({ message: "Reference already exists" }, 422);
      // Spike R1 and S2: a ruleset covers the new ref by `refs/heads/<name>`, `~DEFAULT_BRANCH`, `~ALL` or a pattern.
      const covering = ready.rulesets.filter((r: any) => r.enforcement === "active" && coversBranch(r, name, ready.defaultBranch));
      const types = (r: any) => (r.rules ?? []).map((rule: any) => rule.type);
      const bypassed = (r: any) => held.app === "merge" && (r.bypass_actors ?? []).some((a: any) => a.actor_id === FAKE_GITHUB.mergeAppId && a.actor_type === "Integration");
      // The review ruleset's required status has no bypass, and applies to creating a ref: only at a commit the App the rule
      // names (`integration_id`) marked, which here is only ever the merge App (`statuses` holds its marks alone; "foreign"
      // sets none). Its `pull_request` rule doesn't stop a creation. Either refusal answers only "Reference update failed".
      const markedFor = (r: any) => (r.rules ?? []).filter((rule: any) => rule.type === "required_status_checks").flatMap((rule: any) => rule.parameters?.required_status_checks ?? [])
        .every((check: any) => check.integration_id === FAKE_GITHUB.mergeAppId && (statuses.get(repo) ?? []).some((st) => st.sha === sha && st.state === "success" && st.context === check.context));
      const refused = covering.some((r: any) => (types(r).includes("required_status_checks") && !markedFor(r)) || (types(r).includes("creation") && !bypassed(r)));
      if (refused) return answer({ message: "Reference update failed" }, 422);
      agentRepos.set(repo, { ...script, refs: { ...refs, [name]: sha } });
      if (script.refCreate === "lost") return answer({ message: "SECRET-PROVIDER-TEXT" }, 500);
      return answer({ ref: `refs/heads/${name}`, object: { type: "commit", sha } }, 201);
    }
    // A write straight to a branch: the update rule refuses everyone but the merge App, and Podster's merge App never asks.
    if (pushing && request.method !== "GET") {
      const ref = pushing[2].startsWith("git/refs/heads/");
      return answer({ message: "Repository rule violations found" }, ref ? 422 : 409);
    }
    if (marking && request.method === "POST") {
      if (held.app !== "merge" || held.permissions.statuses !== "write") return denied();
      if (typeof script.status === "number" && script.status !== 201) return answer({ message: "SECRET-PROVIDER-TEXT" }, script.status);
      // "drop": GitHub says done and the status isn't there. "foreign": it's there, set by some other App.
      if (script.status === "drop" || script.status === "foreign") return answer({ state: body?.state, context: body?.context }, 201);
      statuses.set(repo, [...(statuses.get(repo) ?? []), { sha: marking[2], state: body?.state, context: body?.context }]);
      return answer({ state: body?.state, context: body?.context, description: "SECRET-STATUS-TEXT" }, 201);
    }
    if (comparing && request.method === "GET") {
      if (!held.permissions.contents) return denied();
      if (typeof script.compare === "number") return answer({ message: "SECRET-PROVIDER-TEXT" }, script.compare);
      if (typeof script.compare === "object") {
        mergeCalls.push({ repo, method: request.method, path, permissions: held.permissions, status: script.compare.kind === "429" ? 429 : 403, body });
        return limitedAnswer(script.compare);
      }
      const has = (script.has ?? []).includes(comparing[3]);
      return answer({ status: script.compare ?? (has ? "behind" : "ahead"), commits: [{ commit: { message: "SECRET-COMMIT-MESSAGE" } }] });
    }
    if (merging && request.method === "PUT") {
      // The update rule: only the merge App may change the default branch.
      if (held.app !== "merge") return answer({ message: "Repository rule violations found" }, 405);
      if (held.permissions.contents !== "write" || held.permissions.pull_requests !== "write") return denied();
      const pull = script.pulls?.[merging[2]];
      if (!pull) return answer({ message: "Not Found" }, 404);
      if (script.merge === "error") return answer({ message: "SECRET-PROVIDER-TEXT" }, 500);
      if (script.merge === "refuse") return answer({ message: "Repository rule violations found" }, 405);
      // Someone pushes just before the call lands: GitHub refuses, since the head isn't the commit named any more.
      if (script.merge === "moved" && !pull.merged) pull.head_sha = "ee".repeat(20);
      // Someone else merges a different head just before the call lands. GitHub then answers 200 to this call too.
      if (script.merge === "merged_by_other" && !pull.merged) Object.assign(pull, { head_sha: "ee".repeat(20), merged: true, state: "closed", merge_commit_sha: "8d".repeat(20), merged_by: 31337 });
      // Already merged: GitHub says it merged, again.
      if (pull.merged) return answer({ sha: pull.merge_commit_sha, merged: true, message: "Pull Request successfully merged" });
      if ((pull.state ?? "open") !== "open" || pull.draft) return answer({ message: "Pull Request is not mergeable" }, 405);
      if (body?.sha !== pull.head_sha) return answer({ message: "Head branch was modified. Review and try the merge again." }, 409);
      if (body?.merge_method !== "merge") return answer({ message: "merge method not allowed" }, 405);
      // The review rule: a status the merge App set on exactly this commit.
      const marked = (statuses.get(repo) ?? []).some((s) => s.sha === pull.head_sha && s.state === "success" && s.context === "podster/review");
      if (!marked) return answer({ message: "Required status check \"podster/review\" is expected." }, 405);
      // A promotion's pull request (issue 835, slice R5) merges into its own base branch: a new merge commit there, whose
      // parents are the base's head and the pull request's head, in that order.
      const into = pull.head_ref && pull.base_ref ? script.refs?.[pull.base_ref] : undefined;
      if (into) {
        promotionMerges += 1;
        const merged = `7e${promotionMerges.toString(16).padStart(6, "0")}`.padEnd(40, "7");
        Object.assign(pull, { merged: true, state: "closed", merge_commit_sha: merged, merged_by: FAKE_GITHUB.mergeBotId });
        agentRepos.set(repo, { ...script, refs: { ...script.refs, [pull.base_ref!]: merged }, commits: { ...(script.commits ?? {}), [merged]: [into, pull.head_sha] } });
        if (script.merge === "lost") return answer({ message: "SECRET-PROVIDER-TEXT" }, 500);
        return answer({ sha: merged, merged: true, message: "Pull Request successfully merged" });
      }
      Object.assign(pull, { merged: true, state: "closed", merge_commit_sha: "9e".repeat(20), merged_by: FAKE_GITHUB.mergeBotId });
      agentRepos.set(repo, { ...script, has: [...(script.has ?? []), pull.head_sha] });
      // The repository's default branch is changed a moment after the merge lands.
      if (script.merge === "default_moves") agentRepos.set(repo, { ...agentRepos.get(repo), defaultBranch: "trunk" });
      // The repository can't be read for a moment after the merge lands, so its default branch isn't known.
      if (script.merge === "default_unreadable") agentRepos.set(repo, { ...agentRepos.get(repo), describe: 503 });
      if (script.merge === "lost") return answer({ message: "SECRET-PROVIDER-TEXT" }, 500);
      return answer({ sha: pull.merge_commit_sha, merged: true, message: "Pull Request successfully merged" });
    }
    return null;
  }
  return fakeGithub;
}
