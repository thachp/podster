// A stand-in for GitHub's side of linking a person's own repository (issue 741, slice E5): the upstream App, which reads
// the picked repository, and the forks the fork App makes in Podster's organization, which the provisioning App then sets
// up, reads back and, on a failure, deletes; and, since slice E6, the merge App's sync of a fork from its upstream
// (`merge-upstream`) and the read of its head after; and, since slice E7, a send: the merge App's `podster/pr/*` branch on a
// fork, and the upstream App's pull request from it on the upstream, with reads of it; and, since slice E8, the
// provisioning App archiving, unarchiving and deleting a fork and setting its default branch, and an upstream that is
// renamed, archived, deleted or loses its installation; and, since E10's finding on staging (2026-12-02), the copy's
// rulesets as GitHub enforces them on `merge-upstream` (a default-branch rule the merge App doesn't bypass refuses it, as a
// managed repository's review ruleset did on every copy), the compare the merge App reads after a refusal, and the
// provisioning App's removal of a ruleset. It runs in the test runner as the Workers' outbound service, asked before
// test/fake-github.ts, so nothing reaches GitHub. It takes only what is its own: the upstream App's JWT, the provisioning
// App's token requests for a fork (which ask for Contents) or narrowed to a fork it made, the merge App's narrowed to a
// fork it made, and the tokens it issued. Each
// test registers upstreams of its own, by ID, so spec files running at once never share state. Tokens are made-up values
// and stay out of what it reports.
import { createVerify, generateKeyPairSync } from "node:crypto";
import { appJwtValid, FAKE_GITHUB } from "./fake-github.ts";

export const FAKE_UPSTREAM = { appId: 777010, slug: "podster-test-upstream" };
/** The login GitHub shows for the upstream App's bot, the author of every pull request it opens. */
const BOT = { login: `${FAKE_UPSTREAM.slug}[bot]`, type: "Bot" };
const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
/** As GitHub hands an App's key out: PKCS#1 PEM. */
export const FAKE_UPSTREAM_KEY_PEM = pair.privateKey.export({ type: "pkcs1", format: "pem" }) as string;

/** How the fork side behaves for one upstream. */
type ForkScript = {
  /**
   * ok; not_allowed (422); refused (403); lost (makes it, answers 500). Whatever it says, a fork call for an upstream
   * whose network already has a fork in Podster's organization is answered as GitHub does: `202` with that fork, under
   * its own name and creation time, and nothing new is made.
   */
  fork?: string;
  /** The existing fork a second fork call answers with carries the name that call asked for, as if it matched. */
  existingName?: boolean;
  /** The upstream's fork list leaves Podster's organization's fork out. */
  hideForks?: boolean;
  /** The upstream's fork list is longer than the job reads: every page is full, of other owners' forks. */
  manyForks?: boolean;
  /** Token requests narrowed to a fork answer `422` after this many, as GitHub does when it won't narrow one. */
  refuseMintAfter?: number;
  /** How many reads of the fork's default branch answer 404 before its commit shows. */
  readyAfter?: number;
  /** The `parent` the fork reads back with, if not the upstream. */
  parent?: number | null;
  /** The fork's visibility, if not the upstream's. */
  private?: boolean;
  /** A status for creating a ruleset on the fork, if not 201. */
  ruleset?: number;
  /** A status for deleting the fork, if not 204. */
  remove?: number;
  /** A status for archiving or unarchiving the fork, if not 200. */
  archive?: number;
  /** How `merge-upstream` answers, if not as GitHub would: a status (with no change), or "merge" (200, a merge commit). */
  sync?: number | "merge";
  /** How opening a pull request answers, if not 201: a status (nothing made), or "lost" (made, then 500). */
  open?: number | "lost";
};
/** A pull request on an upstream, as GitHub keeps it. Its title and body are kept so a test can read what was sent. */
type Pull = {
  number: number; title: string; body: string; head: { label: string; ref: string; sha: string; repo: { id: number } }; base: { ref: string; repo: { id: number } };
  state: "open" | "closed"; merged: boolean; maintainer_can_modify: boolean; user: { login: string; type: string };
};
type Upstream = {
  id: number; name: string; ownerId: number; installation: number; private: boolean; archived: boolean; fork: boolean; size: number; hasCommit: boolean;
  /** The default branch's head. */
  head: string;
  /** The installation is gone (404) or suspended (403), or doesn't reach this repository (422). */
  access?: number;
  /** Its default branch's name, `main` unless a test renames it. */
  defaultBranch: string;
  /** Deleted: a token is still minted for it, and GitHub then answers 404 by its ID. */
  gone?: boolean;
  script: ForkScript;
};
type Fork = {
  id: number; name: string; upstream: number; private: boolean; parent: number | null; reads: number; actionsEnabled: boolean;
  settings: Record<string, boolean>; workflow: { default_workflow_permissions: string; can_approve_pull_request_reviews: boolean };
  rulesets: any[]; deleted: boolean; createdAt: number; mints: number; archived: boolean; defaultBranch: string;
  /** The default branch's head, and whether it holds a commit the upstream doesn't, so it isn't a fast-forward. */
  head: string; diverged: boolean;
  /** Its other branches, by name, at their commits. */
  refs: Record<string, string>;
};
type Call = { method: string; path: string; body: unknown; who: "upstream" | "fork" | "setup" | "sync" | "send" };

const upstreams = new Map<number, Upstream>();
const forks = new Map<number, Fork>();
/** Each token this stand-in issued: what it's for, and for which upstream's test. */
const tokens = new Map<string, { kind: "upstream" | "fork" | "setup" | "sync"; upstream: number; repos: number[]; permissions: Record<string, string>; live: boolean }>();
const calls = new Map<number, Call[]>();
/** Each upstream's pull requests, by number. */
const pulls = new Map<number, Pull[]>();
let nextPull = 40;
let nextFork = 600_000;
let nextRuleset = 7_000;

const json = (body: unknown, status = 200) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const decode = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));

/** Whether `bearer` is the upstream App's own JWT, signed with its key, naming it and living under ten minutes. */
function upstreamJwt(bearer: string): boolean {
  const [header, claims, signature] = bearer.split(".");
  if (!header || !claims || !signature) return false;
  try {
    const { alg } = decode(header);
    const { iss, iat, exp } = decode(claims);
    const now = Math.floor(Date.now() / 1000);
    if (alg !== "RS256" || iss !== String(FAKE_UPSTREAM.appId) || exp - iat > 600 || iat > now || exp < now) return false;
    return createVerify("RSA-SHA256").update(`${header}.${claims}`).verify(pair.publicKey, Buffer.from(signature, "base64url"));
  } catch {
    return false;
  }
}

const mint = (kind: "upstream" | "fork" | "setup" | "sync", upstream: number, repos: number[], permissions: Record<string, string>) => {
  const token = `ghs_upfake_${crypto.randomUUID().replaceAll("-", "")}`;
  tokens.set(token, { kind, upstream, repos, permissions, live: true });
  return json({ token, expires_at: new Date(Date.now() + 3_600_000).toISOString(), permissions, repository_selection: repos.length ? "selected" : "all", ...(repos.length ? { repositories: repos.map((id) => ({ id })) } : {}) }, 201);
};

const log = (upstream: number, call: Call) => calls.set(upstream, [...(calls.get(upstream) ?? []), call]);

/** The login every upstream's owner has here, as `GET /repositories/:upstream` and a fork's `parent` show it. */
const UPSTREAM_OWNER = "someone";

/**
 * Whether GitHub's rulesets refuse the merge App an update of the fork's default branch: an active ruleset on it with a
 * rule that an update by an App outside its bypass list breaks. `~ALL` covers it too (F-6's `podster-branches`, spike S2); a
 * `tag` ruleset covers no branch. `update` is one, and so are `pull_request` and
 * `required_status_checks`, since `merge-upstream` makes no pull request and sets no status.
 */
const refusesMergeApp = (f: Fork) => f.rulesets.some((r) => r.enforcement === "active" && (r.target ?? "branch") === "branch"
  && (r.conditions?.ref_name?.include ?? []).some((inc: string) => inc === "~DEFAULT_BRANCH" || inc === "~ALL")
  && !(r.bypass_actors ?? []).some((a: any) => a.actor_id === FAKE_GITHUB.mergeAppId && a.actor_type === "Integration" && a.bypass_mode === "always")
  && (r.rules ?? []).some((rule: any) => ["update", "pull_request", "required_status_checks"].includes(rule.type)));

/** The review ruleset a copy carried when setup made one, before 2026-12-02: a managed repository's, with no bypass actor. */
const legacyReview = () => ({
  name: "podster-review", target: "branch", enforcement: "active", conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } }, bypass_actors: [] as unknown[],
  rules: [
    { type: "pull_request", parameters: { required_approving_review_count: 0, dismiss_stale_reviews_on_push: false, require_code_owner_review: false, require_last_push_approval: false, required_review_thread_resolution: false } },
    { type: "required_status_checks", parameters: { strict_required_status_checks_policy: false, required_status_checks: [{ context: "podster/review", integration_id: FAKE_GITHUB.mergeAppId }] } },
  ],
  id: nextRuleset++, source_type: "Repository",
});

const forkView = (f: Fork) => ({
  id: f.id, name: f.name, full_name: `${FAKE_GITHUB.orgLogin}/${f.name}`, private: f.private, archived: f.archived, fork: true, default_branch: f.defaultBranch,
  owner: { id: FAKE_GITHUB.orgId, login: FAKE_GITHUB.orgLogin }, ...(f.parent === null ? {} : { parent: { id: f.parent, full_name: `${UPSTREAM_OWNER}/else`, owner: { login: UPSTREAM_OWNER } } }), ...f.settings,
  created_at: new Date(Math.floor(f.createdAt / 1000) * 1000).toISOString().replace(".000Z", "Z"),
});

/** Answers a request that is this stand-in's, or returns null. */
export async function fakeGithubUpstream(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.hostname === "github-upstream-fake.example.com") {
    if (url.pathname === "/upstream") {
      const { script, ...rest } = (await request.json()) as Partial<Upstream> & { id: number; installation: number };
      upstreams.set(rest.id, { name: `app-${rest.id}`, ownerId: 31_337, private: false, archived: false, fork: false, size: 2048, hasCommit: true, head: "ab".repeat(20), defaultBranch: "main", ...upstreams.get(rest.id), ...rest, script: { ...(upstreams.get(rest.id)?.script ?? {}), ...(script ?? {}) } } as Upstream);
      return json({ ok: true });
    }
    // A commit lands on the upstream's default branch.
    if (url.pathname === "/push") {
      const { upstream, sha } = (await request.json()) as { upstream: number; sha: string };
      const found = upstreams.get(upstream);
      if (found) found.head = sha;
      return json({ ok: !!found });
    }
    // A commit lands on the fork's default branch that the upstream doesn't have, as nothing Podster runs would do.
    if (url.pathname === "/diverge") {
      const { fork, sha } = (await request.json()) as { fork: number; sha: string };
      const found = forks.get(fork);
      if (found) Object.assign(found, { head: sha, diverged: true });
      return json({ ok: !!found });
    }
    // The fork as setup made it before 2026-12-02: with a managed repository's review ruleset, put first.
    // With `bypassMerge`, someone has since added the merge App to its bypass list.
    // The fork as a copy set up before F-6 (ruling 130) carries it: without `podster-branches`, `podster-tasks` and `podster-tags`.
    if (url.pathname === "/before-branch-rules") {
      const { fork } = (await request.json()) as { fork: number };
      const found = forks.get(fork);
      if (found) found.rulesets = found.rulesets.filter((r) => !["podster-branches", "podster-tasks", "podster-tags"].includes(r.name));
      return json({ ok: !!found });
    }
    if (url.pathname === "/legacy-review") {
      const { fork, bypassMerge } = (await request.json()) as { fork: number; bypassMerge?: boolean };
      const found = forks.get(fork);
      const made = legacyReview();
      if (bypassMerge) made.bypass_actors = [{ actor_id: FAKE_GITHUB.mergeAppId, actor_type: "Integration", bypass_mode: "always" }];
      if (found) found.rulesets.unshift(made);
      return json({ ok: !!found });
    }
    // A branch on the fork, as if something had made it there.
    if (url.pathname === "/ref") {
      const { fork, branch, sha } = (await request.json()) as { fork: number; branch: string; sha: string };
      const found = forks.get(fork);
      if (found) found.refs[branch] = sha;
      return json({ ok: !!found });
    }
    // Someone opens a pull request on the upstream themselves: from `head` (`owner:branch`), on the fork's `ref` at `sha`.
    if (url.pathname === "/foreign-pull") {
      const { upstream, head, ref, sha, login, type } = (await request.json()) as { upstream: number; head: string; ref: string; sha: string; login: string; type: string };
      const fork = [...forks.values()].find((f) => f.upstream === upstream && !f.deleted);
      if (!fork) return json({ ok: false });
      const made: Pull = {
        number: nextPull++, title: "theirs", body: "", head: { label: head, ref, sha, repo: { id: fork.id } }, base: { ref: "main", repo: { id: upstream } },
        state: "open", merged: false, maintainer_can_modify: false, user: { login, type },
      };
      pulls.set(upstream, [...(pulls.get(upstream) ?? []), made]);
      return json({ ok: true, number: made.number });
    }
    // The person merges, closes or reopens a pull request on GitHub.
    if (url.pathname === "/pull-state") {
      const { upstream, number, state } = (await request.json()) as { upstream: number; number: number; state: "open" | "closed" | "merged" };
      const found = pulls.get(upstream)?.find((p) => p.number === number);
      if (found) Object.assign(found, { state: state === "open" ? "open" : "closed", merged: state === "merged" });
      return json({ ok: !!found });
    }
    if (url.pathname === "/age") {
      const { fork, ms } = (await request.json()) as { fork: number; ms: number };
      const found = forks.get(fork);
      if (found) found.createdAt -= ms;
      return json({ ok: !!found });
    }
    if (url.pathname === "/state") {
      const id = Number(url.searchParams.get("upstream"));
      const own = [...forks.values()].filter((f) => f.upstream === id);
      return json({
        calls: calls.get(id) ?? [],
        forks: own.map(({ rulesets, ...f }) => ({ ...f, rulesets: rulesets.map((r) => r.name) })),
        pulls: pulls.get(id) ?? [],
        live: [...tokens.values()].filter((t) => t.upstream === id && t.live).map((t) => t.kind),
      });
    }
    return json({ message: "no" }, 404);
  }
  if (url.hostname !== "api.github.com") return null;
  const bearer = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  const path = url.pathname;
  const tokenRoute = path.match(/^\/app\/installations\/(\d+)\/access_tokens$/);
  // The upstream App reading itself, by its JWT: its ID and slug, as GitHub answers `GET /app`.
  if (path === "/app" && request.method === "GET" && upstreamJwt(bearer)) return json({ id: FAKE_UPSTREAM.appId, slug: FAKE_UPSTREAM.slug, name: "Podster test upstream" });

  if (tokenRoute && request.method === "POST") {
    // The upstream App: a token for one installation of a person's, narrowed to what's asked.
    if (upstreamJwt(bearer)) {
      const body = (await request.clone().json()) as any;
      const installation = Number(tokenRoute[1]);
      const wanted: number[] = Array.isArray(body?.repository_ids) ? body.repository_ids : [];
      const target = upstreams.get(wanted[0]);
      const mine = [...upstreams.values()].filter((u) => u.installation === installation);
      if (!mine.length) return json({ message: "Not Found" }, 404);
      if (!target || target.installation !== installation || wanted.length !== 1) return json({ message: "no such repository" }, 422);
      log(target.id, { method: "POST", path: "/app/installations/:id/access_tokens", body, who: "upstream" });
      if (target.access) return json({ message: "SECRET-PROVIDER-TEXT" }, target.access);
      return mint("upstream", target.id, wanted, body?.permissions ?? {});
    }
    // The provisioning App, as the fork App (asking for Contents), or for a fork this stand-in made; or the merge App, for
    // a fork this stand-in made. Anything else is test/fake-github.ts's.
    const app = appJwtValid(bearer, tokenRoute[1]);
    if (app !== "provision" && app !== "merge") return null;
    const body = (await request.clone().json()) as any;
    const wanted: number[] = Array.isArray(body?.repository_ids) ? body.repository_ids : [];
    if (app === "merge") {
      const fork = wanted.length === 1 ? forks.get(wanted[0]) : undefined;
      if (!fork) return null;
      log(fork.upstream, { method: "POST", path: "/app/installations/:id/access_tokens", body, who: "sync" });
      if (fork.deleted) return json({ message: "no such repository" }, 422);
      return mint("sync", fork.upstream, wanted, body?.permissions ?? {});
    }
    if (!wanted.length && body?.permissions?.contents) return mint("fork", 0, [], body.permissions);
    if (wanted.length === 1 && forks.has(wanted[0])) {
      const fork = forks.get(wanted[0])!;
      log(fork.upstream, { method: "POST", path: "/app/installations/:id/access_tokens", body, who: "setup" });
      fork.mints += 1;
      const limit = upstreams.get(fork.upstream)?.script.refuseMintAfter;
      if (fork.deleted || (limit && fork.mints > limit)) return json({ message: "no such repository" }, 422);
      return mint("setup", fork.upstream, wanted, body?.permissions ?? {});
    }
    return null;
  }
  const held = tokens.get(bearer);
  if (!held) return null;
  const text = request.method === "GET" ? "" : await request.text();
  const body = text ? JSON.parse(text) : null;
  if (path === "/installation/token" && request.method === "DELETE") {
    held.live = false;
    return json(null, 204);
  }
  if (!held.live) return json({ message: "Bad credentials" }, 401);
  const scoped = path.match(/^\/repositories\/(\d+)(\/.*)?$/);
  if (!scoped) return json({ message: "Not Found" }, 404);
  const repoId = Number(scoped[1]);
  const rest = scoped[2] ?? "";

  if (held.kind === "upstream") {
    const up = upstreams.get(repoId);
    if (!up || !held.repos.includes(repoId)) return json({ message: "Not Found" }, 404);
    log(up.id, { method: request.method, path: `/repositories/:upstream${rest}`, body, who: "upstream" });
    if (up.gone) return json({ message: "Not Found" }, 404);
    if (rest === "" && request.method === "GET") return json({ id: up.id, name: up.name, full_name: `someone/${up.name}`, private: up.private, archived: up.archived, fork: up.fork, size: up.size, default_branch: up.defaultBranch, owner: { id: up.ownerId, login: "someone" } });
    if (rest === `/branches/${up.defaultBranch}` && request.method === "GET") return up.hasCommit ? json({ name: up.defaultBranch, commit: { sha: up.head } }) : json({ message: "Branch not found" }, 404);
    // A send (slice E7). Reading or listing pull requests needs Pull requests read or write, and opening one write.
    const pullRights = held.permissions.pull_requests;
    if (rest === "/pulls" && request.method === "GET") {
      if (!pullRights) return json({ message: "Resource not accessible by integration" }, 403);
      const head = url.searchParams.get("head");
      return json((pulls.get(up.id) ?? []).filter((p) => !head || p.head.label === head));
    }
    if (rest === "/pulls" && request.method === "POST") {
      if (pullRights !== "write") return json({ message: "Resource not accessible by integration" }, 403);
      if (up.archived) return json({ message: "SECRET-PROVIDER-TEXT" }, 403);
      const mode = up.script.open;
      if (typeof mode === "number") return json({ message: "SECRET-PROVIDER-TEXT" }, mode);
      const [owner, ref] = String(body?.head ?? "").split(/:(.*)/s);
      const fork = [...forks.values()].find((f) => f.upstream === up.id && !f.deleted);
      const sha = fork?.refs[ref];
      if (owner !== FAKE_GITHUB.orgLogin || !fork || !sha || body?.base !== up.defaultBranch) return json({ message: "Validation Failed" }, 422);
      if ((pulls.get(up.id) ?? []).some((p) => p.head.label === body.head && p.state === "open")) return json({ message: "A pull request already exists" }, 422);
      const made: Pull = {
        number: nextPull++, title: body?.title, body: body?.body, head: { label: body.head, ref, sha, repo: { id: fork.id } }, base: { ref: up.defaultBranch, repo: { id: up.id } },
        state: "open", merged: false, maintainer_can_modify: body?.maintainer_can_modify === true, user: BOT,
      };
      pulls.set(up.id, [...(pulls.get(up.id) ?? []), made]);
      if (mode === "lost") return json({ message: "SECRET-PROVIDER-TEXT" }, 500);
      return json(made, 201);
    }
    const onePull = rest.match(/^\/pulls\/(\d+)$/);
    if (onePull && request.method === "GET") {
      if (!pullRights) return json({ message: "Resource not accessible by integration" }, 403);
      const found = (pulls.get(up.id) ?? []).find((p) => p.number === Number(onePull[1]));
      return found ? json(found) : json({ message: "Not Found" }, 404);
    }
    if (rest === "/forks" && request.method === "GET") {
      const page = Number(url.searchParams.get("page") ?? "1");
      if (up.script.manyForks) return json(Array.from({ length: 100 }, (_, i) => ({ id: 1_000_000 + page * 100 + i, owner: { id: 5_000 + i } })));
      const own = up.script.hideForks ? [] : [...forks.values()].filter((f) => f.upstream === up.id && !f.deleted);
      return json(page === 1 ? own.map((f) => ({ id: f.id, owner: { id: FAKE_GITHUB.orgId } })) : []);
    }
    return json({ message: "not the upstream App's" }, 403);
  }

  if (held.kind === "fork") {
    const up = upstreams.get(repoId);
    if (!up || rest !== "/forks" || request.method !== "POST") return json({ message: "Not Found" }, 404);
    log(up.id, { method: "POST", path: "/repositories/:upstream/forks", body, who: "fork" });
    // An organization holds one fork of a network: GitHub answers with the one already there.
    const existing = [...forks.values()].find((f) => f.upstream === up.id && !f.deleted);
    if (existing) return json({ ...forkView(existing), ...(up.script.existingName ? { name: body?.name } : {}) }, 202);
    const mode = up.script.fork ?? "ok";
    if (mode === "not_allowed") return json({ message: "SECRET-PROVIDER-TEXT" }, 422);
    if (mode === "refused") return json({ message: "SECRET-PROVIDER-TEXT" }, 403);
    const fork: Fork = {
      id: nextFork++, name: body?.name, upstream: up.id, private: up.script.private ?? up.private, createdAt: Date.now(), mints: 0, head: up.head, diverged: false, refs: {},
      archived: false, defaultBranch: up.defaultBranch,
      parent: up.script.parent === undefined ? up.id : up.script.parent, reads: 0, actionsEnabled: true,
      settings: { has_issues: false, has_wiki: true, has_projects: true, has_discussions: false, allow_auto_merge: false, delete_branch_on_merge: false },
      workflow: { default_workflow_permissions: "write", can_approve_pull_request_reviews: false }, rulesets: [], deleted: false,
    };
    forks.set(fork.id, fork);
    if (mode === "lost") return json({ message: "SECRET-PROVIDER-TEXT" }, 500);
    return json(forkView(fork), 202);
  }

  // The merge App's token, narrowed to one fork: `merge-upstream`, which brings the fork's default branch up to the
  // upstream's as GitHub does, and reads of the branch. It can't do anything else here.
  if (held.kind === "sync") {
    const fork = forks.get(repoId);
    if (!fork || !held.repos.includes(repoId) || fork.deleted) return json({ message: "Not Found" }, 404);
    const up = upstreams.get(fork.upstream)!;
    const sending = rest.startsWith("/git/");
    log(fork.upstream, { method: request.method, path: `/repositories/:fork${rest}`, body, who: sending ? "send" : "sync" });
    // A send's branch: read by its full name, encoded as one part, and made only where it isn't, never moved.
    const ref = rest.match(/^\/git\/ref\/([^/]+)$/);
    if (ref && request.method === "GET") {
      const name = decodeURIComponent(ref[1]).replace(/^heads\//, "");
      const sha = fork.refs[name];
      return sha ? json({ ref: `refs/heads/${name}`, object: { type: "commit", sha } }) : json({ message: "Not Found" }, 404);
    }
    if (rest === "/git/refs" && request.method === "POST") {
      if (held.permissions.contents !== "write") return json({ message: "Resource not accessible by integration" }, 403);
      const name = String(body?.ref ?? "").replace(/^refs\/heads\//, "");
      if (fork.archived) return json({ message: "Repository was archived so is read-only." }, 403);
      if (fork.refs[name] || name === fork.defaultBranch) return json({ message: "Reference already exists" }, 422);
      fork.refs[name] = body?.sha;
      return json({ ref: body?.ref, object: { type: "commit", sha: body?.sha } }, 201);
    }
    // A branch removed, as GitHub does: never the default branch.
    const dropped = rest.match(/^\/git\/refs\/([^/]+)$/);
    if (dropped && request.method === "DELETE") {
      if (held.permissions.contents !== "write") return json({ message: "Resource not accessible by integration" }, 403);
      const name = decodeURIComponent(dropped[1]).replace(/^heads\//, "");
      if (name === fork.defaultBranch) return json({ message: "Cannot delete the default branch" }, 422);
      if (!fork.refs[name]) return json({ message: "Reference does not exist" }, 422);
      delete fork.refs[name];
      return json(null, 204);
    }
    if (rest === "/merge-upstream" && request.method === "POST") {
      const scripted = up.script.sync;
      if (typeof scripted === "number") return json({ message: "SECRET-PROVIDER-TEXT" }, scripted);
      // GitHub syncs a fork's branch from the upstream's branch of the same name: one the upstream doesn't have is refused.
      if (body?.branch !== fork.defaultBranch || body?.branch !== up.defaultBranch) return json({ message: "Branch not found" }, 422);
      if (fork.diverged) return json({ message: "SECRET-PROVIDER-TEXT" }, 409);
      // A fast-forward the fork's rules don't let the merge App make: refused before anything is written.
      if (fork.head !== up.head && refusesMergeApp(fork)) return json({ message: "Repository rule violations found\n\nChanges must be made through a pull request.\n\nSECRET-PROVIDER-TEXT" }, 422);
      if (scripted === "merge") {
        fork.head = "cd".repeat(20);
        return json({ message: "SECRET-PROVIDER-TEXT", merge_type: "merge", base_branch: "someone:main" });
      }
      if (fork.head === up.head) return json({ message: "SECRET-PROVIDER-TEXT", merge_type: "none", base_branch: "someone:main" });
      fork.head = up.head;
      return json({ message: "SECRET-PROVIDER-TEXT", merge_type: "fast-forward", base_branch: "someone:main" });
    }
    if (rest === `/branches/${fork.defaultBranch}` && request.method === "GET") return json({ name: fork.defaultBranch, commit: { sha: fork.head } });
    // The fork itself, with its parent, which reading metadata allows.
    if (rest === "" && request.method === "GET") return json(forkView(fork));
    // A compare on the fork, its default branch as the base and a branch of its parent's as the head, `owner:branch`, as
    // GitHub takes a branch of another repository in the network. `ahead` is the parent holding commits the fork doesn't.
    const compared = rest.match(/^\/compare\/([^/]+)\.\.\.([^/]+)$/);
    if (compared && request.method === "GET") {
      const [base, head] = [decodeURIComponent(compared[1]), decodeURIComponent(compared[2])];
      const [owner, branch] = head.split(/:(.*)/s);
      if (base !== fork.defaultBranch || owner !== UPSTREAM_OWNER || branch !== up.defaultBranch || fork.parent !== up.id) return json({ message: "Not Found" }, 404);
      const status = fork.diverged ? "diverged" : fork.head === up.head ? "identical" : "ahead";
      return json({ status, ahead_by: status === "ahead" ? 1 : 0, behind_by: fork.diverged ? 1 : 0, commits: [] });
    }
    return json({ message: "not the merge App's here" }, 403);
  }

  // The provisioning App's token, narrowed to one fork: setup, the read-back and the delete.
  const fork = forks.get(repoId);
  if (!fork || !held.repos.includes(repoId) || fork.deleted) return json({ message: "Not Found" }, 404);
  const up = upstreams.get(fork.upstream)!;
  log(fork.upstream, { method: request.method, path: `/repositories/:fork${rest}`, body, who: "setup" });
  if (rest === "" && request.method === "GET") return json(forkView(fork));
  if (rest === "" && request.method === "DELETE") {
    if (up.script.remove && up.script.remove !== 204) return json({ message: "no" }, up.script.remove);
    fork.deleted = true;
    return json(null, 204);
  }
  if (rest === "" && request.method === "PATCH") {
    // Archiving or unarchiving, as GitHub does: an archived repository takes no other change.
    if (typeof body?.archived === "boolean") {
      if (up.script.archive && up.script.archive !== 200) return json({ message: "SECRET-PROVIDER-TEXT" }, up.script.archive);
      fork.archived = body.archived;
      return json(forkView(fork));
    }
    if (fork.archived) return json({ message: "Repository was archived so is read-only." }, 403);
    // A new default branch must be a branch the fork has: the old default keeps its head under its own name.
    if (typeof body?.default_branch === "string") {
      const next = body.default_branch;
      if (next !== fork.defaultBranch) {
        const sha = fork.refs[next];
        if (!sha) return json({ message: "Validation Failed" }, 422);
        fork.refs[fork.defaultBranch] = fork.head;
        delete fork.refs[next];
        Object.assign(fork, { defaultBranch: next, head: sha });
      }
      return json(forkView(fork));
    }
    for (const name of Object.keys(fork.settings)) if (typeof body?.[name] === "boolean") fork.settings[name] = body[name];
    return json(forkView(fork));
  }
  if (rest === `/branches/${fork.defaultBranch}` && request.method === "GET") {
    fork.reads += 1;
    return fork.reads > (up.script.readyAfter ?? 0) ? json({ name: fork.defaultBranch, commit: { sha: fork.head } }) : json({ message: "Branch not found" }, 404);
  }
  if (rest === "/actions/permissions" && request.method === "GET") return json({ enabled: fork.actionsEnabled });
  if (rest === "/actions/permissions" && request.method === "PUT") {
    fork.actionsEnabled = body?.enabled !== false;
    return json(null, 204);
  }
  if (rest === "/actions/permissions/workflow" && request.method === "GET") return json(fork.workflow);
  if (rest === "/actions/permissions/workflow" && request.method === "PUT") {
    fork.workflow = { default_workflow_permissions: body?.default_workflow_permissions, can_approve_pull_request_reviews: body?.can_approve_pull_request_reviews };
    return json(null, 204);
  }
  if (rest === "/rulesets" && request.method === "GET") return json(fork.rulesets.map((r) => ({ id: r.id, name: r.name })));
  if (rest === "/rulesets" && request.method === "POST") {
    if (up.script.ruleset && up.script.ruleset !== 201) return json({ message: "no" }, up.script.ruleset);
    const made = { ...body, id: nextRuleset++, source_type: "Repository" };
    fork.rulesets.push(made);
    return json(made, 201);
  }
  const one = rest.match(/^\/rulesets\/(\d+)$/);
  if (one && request.method === "GET") {
    const found = fork.rulesets.find((r) => r.id === Number(one[1]));
    return found ? json(found) : json({ message: "Not Found" }, 404);
  }
  if (one && request.method === "DELETE") {
    const at = fork.rulesets.findIndex((r) => r.id === Number(one[1]));
    if (at < 0) return json({ message: "Not Found" }, 404);
    fork.rulesets.splice(at, 1);
    return json(null, 204);
  }
  return json({ message: "Not Found" }, 404);
}
