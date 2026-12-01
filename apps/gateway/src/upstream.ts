/**
 * "Use my GitHub repository", the gateway's setup flow (issue 741, EXISTING-REPO.md sections 3, 8 and 9; slice E4). The
 * gateway authenticates and translates; it decides nothing about a room. All of it sits behind `EXISTING_REPOSITORIES`,
 * off unless it is exactly `true`; while it's off each route answers as one that doesn't exist.
 *
 * - **Start** (`POST /api/github/upstream/install`): a single-use `state`, bound to this signed-in session, and the
 *   upstream App's install page on github.com to send the person to with it.
 * - **Callback** (`GET /github/upstream/callback`): everything in the URL is client-controlled and trusted for nothing.
 *   The `state` must be one this session started, at most 10 minutes ago, and is spent whatever follows. The `code` is
 *   exchanged with the upstream App's OAuth client for the person's user token, which is kept only if
 *   `GET /user/installations` with that token lists the `installation_id` the URL named. It's sealed (AES-GCM, bound to
 *   the session and the person) and held for at most an hour, outside D1. The answer is always a redirect to Start a
 *   workroom with an outcome word only.
 * - **Installations** (`GET /api/github/upstream/installations`): the upstream App's installations the person's token
 *   lists, as IDs and account names only, so the web can offer one to the picker. It shows, never authorizes.
 * - **Picker** (`GET /api/github/upstream/repositories?installation=…`): what the person's own token reads. It shows,
 *   never authorizes, and the room's job reads everything again before it forks.
 * - **Link** (`POST /api/workspaces/{ws}/repository/link`): reads both IDs again with the person's token, then calls the
 *   API's `linkExistingRepository` with them in the signed assertion as `upstream_link`. This is the only place that
 *   claim is made; the dashboard's `/api/v1/…` passthrough refuses the command's path as well (`allowedPassthrough`).
 *
 * Nothing here writes a log line: no token, code, state, installation or repository name can reach one.
 */
import type { Identity } from "./assertion";
import { callApi, denied, json, passthroughHeaders, type Env } from "./index";

export const UPSTREAM_CALLBACK_PATH = "/github/upstream/callback";
const INSTALL_PATH = "/api/github/upstream/install";
const PICKER_PATH = "/api/github/upstream/repositories";
const INSTALLATIONS_PATH = "/api/github/upstream/installations";
const LINK_PATH = /^\/api\/workspaces\/([^/]+)\/repository\/link$/;
/** How long a started install's `state` may be used (proposed in the contract). */
export const UPSTREAM_STATE_SECONDS = 600;
/** The longest the person's token is kept (EXISTING-REPO.md section 6). */
export const UPSTREAM_TOKEN_SECONDS = 3600;
/** The picker reads at most this many repositories (proposed in the contract), 100 to a page. */
const MAX_REPOSITORIES = 1000;
const PAGE = 100;
/** The installations read lists at most this many (proposed). */
const MAX_INSTALLATIONS = 1000;
/** The size limit, proposed at 1 GB of GitHub's reported size, which is in kilobytes. */
const MAX_SIZE_KB = 1024 * 1024;
const GITHUB_TIMEOUT_MS = 10_000;
const MAX_LINK_BODY = 1024;
const ID = /^[0-9]{1,20}$/;
const WORKSPACE = /^[A-Za-z0-9_-]{1,128}$/;

/** Who is asking: the Better Auth session's own ID and its person's. The sealed token is bound to both. */
export type UpstreamSession = { session: string; user: string };
/** GitHub and the clock, replaceable in tests. */
export type UpstreamDeps = { github?: typeof fetch; now?: () => number };

export const existingRepositoriesOn = (env: Pick<Env, "EXISTING_REPOSITORIES">) => env.EXISTING_REPOSITORIES === "true";
const configured = (env: Env) => Boolean(env.UPSTREAM_APP_CLIENT_ID && env.UPSTREAM_APP_CLIENT_SECRET && env.UPSTREAM_APP_SLUG);

// Sealing. Both keys are derived from the gateway's AUTH_SECRET, each for this purpose only.
type Keys = { seal: CryptoKey; name: CryptoKey };
let keys: { source: string; keys: Promise<Keys> } | undefined;
const encoder = new TextEncoder();

function derivedKeys(secret: string): Promise<Keys> {
  if (keys?.source !== secret) {
    const made = (async () => {
      const base = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveKey"]);
      const params = (info: string) => ({ name: "HKDF", hash: "SHA-256", salt: encoder.encode("podster-upstream-v1"), info: encoder.encode(info) });
      const seal = await crypto.subtle.deriveKey(params("seal"), base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      const name = await crypto.subtle.deriveKey(params("name"), base, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      return { seal, name };
    })();
    keys = { source: secret, keys: made };
  }
  return keys.keys;
}

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromBase64url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/** A keyed name for a value, so what's stored names neither the session nor the state. */
async function keyed(env: Env, kind: string, value: string) {
  return hex(await crypto.subtle.sign("HMAC", (await derivedKeys(env.AUTH_SECRET)).name, encoder.encode(`${kind}\n${value}`)));
}
const tokenKey = async (env: Env, who: UpstreamSession) => `upstream-token:${await keyed(env, "session", who.session)}`;
const stateKey = async (env: Env, state: string) => `upstream-state:${await keyed(env, "state", state)}`;
const bound = (who: UpstreamSession) => encoder.encode(`${who.session}\n${who.user}`);

async function sealToken(env: Env, who: UpstreamSession, token: string, expiresAt: number, ttlSeconds: number) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: bound(who) }, (await derivedKeys(env.AUTH_SECRET)).seal, encoder.encode(JSON.stringify({ t: token, exp: expiresAt })));
  const bytes = new Uint8Array(iv.length + sealed.byteLength);
  bytes.set(iv);
  bytes.set(new Uint8Array(sealed), iv.length);
  await env.OAUTH_KV.put(await tokenKey(env, who), base64url(bytes), { expirationTtl: Math.max(60, ttlSeconds) });
}

/** The person's token, if this session holds one that's still within its hour. Anything else reads as none. */
async function openToken(env: Env, who: UpstreamSession, now: number): Promise<string | null> {
  const stored = await env.OAUTH_KV.get(await tokenKey(env, who));
  if (!stored) return null;
  try {
    const bytes = fromBase64url(stored);
    const opened = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: bound(who) }, (await derivedKeys(env.AUTH_SECRET)).seal, bytes.slice(12));
    const record = JSON.parse(new TextDecoder().decode(opened)) as { t?: unknown; exp?: unknown };
    return typeof record.t === "string" && typeof record.exp === "number" && now < record.exp ? record.t : null;
  } catch {
    return null;
  }
}

const dropToken = async (env: Env, who: UpstreamSession) => env.OAUTH_KV.delete(await tokenKey(env, who));

// GitHub, read with the person's own token.
type Read<T> = { ok: true; body: T } | { ok: false; why: "unauthorized" | "not_found" | "unavailable" };

async function readGithub<T>(deps: UpstreamDeps, token: string, path: string): Promise<Read<T>> {
  try {
    const response = await (deps.github ?? fetch)(`https://api.github.com${path}`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "podster-gateway" },
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
    });
    if (response.status === 401) return { ok: false, why: "unauthorized" };
    if (response.status === 403 || response.status === 404) return { ok: false, why: "not_found" };
    if (!response.ok) return { ok: false, why: "unavailable" };
    return { ok: true, body: (await response.json()) as T };
  } catch {
    return { ok: false, why: "unavailable" };
  }
}

type GithubInstallation = { id?: unknown; account?: { login?: unknown; name?: unknown; slug?: unknown } | null };

/** The upstream App's installations `GET /user/installations` lists for the person's token, a page at a time, until `stop` says so or the cap. */
async function eachInstallation(deps: UpstreamDeps, token: string, stop: (installation: GithubInstallation) => boolean): Promise<Read<{ read: number; total: number }>> {
  let read = 0;
  let total = 0;
  for (let page = 1; page <= MAX_INSTALLATIONS / PAGE; page++) {
    const answer = await readGithub<{ total_count?: unknown; installations?: GithubInstallation[] }>(deps, token, `/user/installations?per_page=${PAGE}&page=${page}`);
    if (!answer.ok) return answer;
    const found = Array.isArray(answer.body.installations) ? answer.body.installations : [];
    if (typeof answer.body.total_count === "number") total = answer.body.total_count;
    for (const installation of found) {
      read++;
      if (stop(installation)) return { ok: true, body: { read, total } };
    }
    if (found.length < PAGE) break;
  }
  return { ok: true, body: { read, total: Math.max(total, read) } };
}

/** Whether `GET /user/installations` with the person's token lists the installation. */
async function listsInstallation(deps: UpstreamDeps, token: string, installation: string): Promise<Read<boolean>> {
  let listed = false;
  const read = await eachInstallation(deps, token, (i) => (listed = typeof i?.id === "number" && String(i.id) === installation));
  return read.ok ? { ok: true, body: listed } : read;
}

type GithubRepository = { id?: unknown; full_name?: unknown; private?: unknown; visibility?: unknown; default_branch?: unknown; size?: unknown; archived?: unknown; fork?: unknown };

/** One installation's repositories the person's token reads, a page at a time, until `stop` says so or the cap. */
async function eachRepository(deps: UpstreamDeps, token: string, installation: string, stop: (repo: GithubRepository) => boolean): Promise<Read<{ read: number; total: number }>> {
  let read = 0;
  let total = 0;
  for (let page = 1; page <= MAX_REPOSITORIES / PAGE; page++) {
    const answer = await readGithub<{ total_count?: unknown; repositories?: GithubRepository[] }>(deps, token, `/user/installations/${installation}/repositories?per_page=${PAGE}&page=${page}`);
    if (!answer.ok) return answer;
    const repositories = Array.isArray(answer.body.repositories) ? answer.body.repositories : [];
    if (typeof answer.body.total_count === "number") total = answer.body.total_count;
    for (const repo of repositories) {
      read++;
      if (stop(repo)) return { ok: true, body: { read, total } };
    }
    if (repositories.length < PAGE) break;
  }
  return { ok: true, body: { read, total: Math.max(total, read) } };
}

/** A repository as the picker shows it. Display only: the room's job reads everything again before it forks. */
function shown(repo: GithubRepository) {
  if (typeof repo.id !== "number" || !Number.isSafeInteger(repo.id) || repo.id < 1) return null;
  const visibility = repo.visibility === "public" || repo.visibility === "private" || repo.visibility === "internal" ? repo.visibility : repo.private === false ? "public" : "private";
  const size = typeof repo.size === "number" && Number.isSafeInteger(repo.size) && repo.size >= 0 ? repo.size : 0;
  const archived = repo.archived === true;
  const fork = repo.fork === true;
  // GitHub's list has no field saying a repository is empty, so the picker doesn't guess: the room's job refuses an empty
  // repository with `upstream_empty` once it reads it (slice E5, architect's ruling of 2026-12-01).
  // The first that applies, in the contract's order. Public repositories only: the owner's ruling of 2026-12-01.
  const refusal = visibility !== "public" ? "private_upstream_not_supported" : size > MAX_SIZE_KB ? "repository_too_large" : archived ? "upstream_archived" : fork ? "upstream_is_fork" : null;
  return {
    id: repo.id,
    full_name: typeof repo.full_name === "string" ? repo.full_name : "",
    visibility,
    default_branch: typeof repo.default_branch === "string" ? repo.default_branch : "",
    size_kb: size,
    archived,
    fork,
    pickable: refusal === null,
    refusal,
  };
}

/** A GitHub read that failed, as the person's answer. A token GitHub refuses is dropped. */
async function failed(env: Env, who: UpstreamSession, why: "unauthorized" | "not_found" | "unavailable", notFound: () => Response) {
  if (why === "unauthorized") {
    await dropToken(env, who);
    return denied("upstream_authorization_required", 401);
  }
  return why === "not_found" ? notFound() : denied("upstream_unavailable", 503);
}

/** GitHub's return from the upstream App's install page. Answers null for any other path. */
export async function handleUpstreamCallback(request: Request, url: URL, env: Env, who: UpstreamSession | null, deps: UpstreamDeps = {}): Promise<Response | null> {
  if (url.pathname !== UPSTREAM_CALLBACK_PATH) return null;
  if (!existingRepositoriesOn(env)) return denied("not_found", 404);
  if (request.method !== "GET") return denied("not_found", 405);
  const now = (deps.now ?? Date.now)();
  const back = (outcome: "connected" | "cancelled" | "requested" | "refused") => new Response(null, { status: 302, headers: { location: `${new URL(env.BASE_URL).origin}/workrooms/new?github=${outcome}`, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  const query = url.searchParams;
  const state = query.get("state");
  if (!who || !state || state.length > 256) return back("refused");
  // Spent whatever follows, so a state works once.
  const key = await stateKey(env, state);
  const record = await env.OAUTH_KV.get(key);
  if (record) await env.OAUTH_KV.delete(key);
  const [owner, issued] = (record ?? "").split("|");
  if (!record || owner !== (await keyed(env, "session", who.session)) || !(now - Number(issued) <= UPSTREAM_STATE_SECONDS * 1000)) return back("refused");
  // A request for the GitHub organization's owner's approval may come back with or without a code: nothing to keep either way.
  if (query.get("setup_action") === "request") return back("requested");
  const code = query.get("code");
  if (!code) return back("cancelled");
  const installation = query.get("installation_id") ?? "";
  if (!ID.test(installation) || code.length > 256 || !configured(env)) return back("refused");
  let token: string;
  let lifetime = UPSTREAM_TOKEN_SECONDS;
  try {
    const exchanged = await (deps.github ?? fetch)("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded", "user-agent": "podster-gateway" },
      body: new URLSearchParams({ client_id: env.UPSTREAM_APP_CLIENT_ID!, client_secret: env.UPSTREAM_APP_CLIENT_SECRET!, code }),
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
    });
    const answer = exchanged.ok ? ((await exchanged.json()) as { access_token?: unknown; expires_in?: unknown }) : null;
    if (typeof answer?.access_token !== "string" || !answer.access_token) return back("refused");
    token = answer.access_token;
    if (typeof answer.expires_in === "number" && answer.expires_in > 0) lifetime = Math.min(lifetime, Math.floor(answer.expires_in));
  } catch {
    return back("refused");
  }
  const listed = await listsInstallation(deps, token, installation);
  if (!listed.ok || !listed.body) return back("refused");
  await sealToken(env, who, token, now + lifetime * 1000, lifetime);
  return back("connected");
}

/** The setup flow's routes under `/api/`. Answers null for any other path. */
export async function handleUpstreamApi(request: Request, url: URL, env: Env, who: UpstreamSession, identity: Identity, deps: UpstreamDeps = {}): Promise<Response | null> {
  const link = LINK_PATH.exec(url.pathname);
  if (url.pathname !== INSTALL_PATH && url.pathname !== PICKER_PATH && url.pathname !== INSTALLATIONS_PATH && !link) return null;
  if (!existingRepositoriesOn(env)) return denied("not_found", 404);
  const now = (deps.now ?? Date.now)();

  if (url.pathname === INSTALL_PATH) {
    if (request.method !== "POST") return denied("not_found", 405);
    if (!configured(env)) return denied("upstream_unavailable", 503);
    const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
    await env.OAUTH_KV.put(await stateKey(env, state), `${await keyed(env, "session", who.session)}|${now}`, { expirationTtl: UPSTREAM_STATE_SECONDS });
    const install = new URL(`https://github.com/apps/${encodeURIComponent(env.UPSTREAM_APP_SLUG!)}/installations/new`);
    install.searchParams.set("state", state);
    return new Response(JSON.stringify({ url: install.toString() }), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  }

  if (url.pathname === INSTALLATIONS_PATH) {
    if (request.method !== "GET") return denied("not_found", 405);
    const token = await openToken(env, who, now);
    if (!token) return denied("upstream_authorization_required", 401);
    const installations: { id: number; account_name: string }[] = [];
    const read = await eachInstallation(deps, token, (i) => {
      if (typeof i?.id === "number" && Number.isSafeInteger(i.id) && i.id >= 1) {
        const account = i.account ?? {};
        const name = [account.login, account.name, account.slug].find((n): n is string => typeof n === "string" && n.length > 0) ?? "";
        installations.push({ id: i.id, account_name: name });
      }
      return false;
    });
    if (!read.ok) return failed(env, who, read.why, () => denied("upstream_unavailable", 503));
    return json({ installations, truncated: read.body.total > read.body.read });
  }

  if (url.pathname === PICKER_PATH) {
    if (request.method !== "GET") return denied("not_found", 405);
    const installation = url.searchParams.get("installation") ?? "";
    if (!ID.test(installation) || !Number.isSafeInteger(Number(installation)) || Number(installation) < 1) return denied("invalid_argument", 400);
    const token = await openToken(env, who, now);
    if (!token) return denied("upstream_authorization_required", 401);
    const listed = await listsInstallation(deps, token, installation);
    if (!listed.ok) return failed(env, who, listed.why, () => denied("installation_not_yours", 403));
    if (!listed.body) return denied("installation_not_yours", 403);
    const repositories: NonNullable<ReturnType<typeof shown>>[] = [];
    const read = await eachRepository(deps, token, installation, (repo) => {
      const one = shown(repo);
      if (one) repositories.push(one);
      return false;
    });
    if (!read.ok) return failed(env, who, read.why, () => denied("installation_not_yours", 403));
    return json({ installation_id: Number(installation), repositories, truncated: read.body.total > read.body.read });
  }

  // The link.
  if (request.method !== "POST") return denied("not_found", 405);
  const text = await request.text();
  const body = text.length <= MAX_LINK_BODY ? linkBody(text) : null;
  if (!body) return denied("invalid_argument", 400);
  const idempotencyKey = request.headers.get("idempotency-key");
  if (!idempotencyKey) return denied("idempotency_key_required", 400);
  const ws = link![1];
  if (!WORKSPACE.test(ws) || identity.kind !== "person") return denied("not_found", 404);
  const token = await openToken(env, who, now);
  if (!token) return denied("upstream_authorization_required", 401);
  const installation = String(body.installation_id);
  const listed = await listsInstallation(deps, token, installation);
  if (!listed.ok) return failed(env, who, listed.why, () => denied("installation_not_yours", 403));
  if (!listed.body) return denied("installation_not_yours", 403);
  let holds = false;
  const read = await eachRepository(deps, token, installation, (repo) => (holds = repo.id === body.upstream_repo_id));
  if (!read.ok) return failed(env, who, read.why, () => denied("not_found", 404));
  if (!holds) return denied("not_found", 404);
  // The IDs just read with the person's token, as facts in the signed assertion. The room compares them with the body.
  const response = await callApi(env, { ...identity, upstreamLink: { installation_id: body.installation_id, upstream_repo_id: body.upstream_repo_id } }, {
    method: "POST",
    path: `/v1/workspaces/${ws}/repository/link`,
    body: JSON.stringify({ upstream_repo_id: body.upstream_repo_id, installation_id: body.installation_id }),
    idempotencyKey,
  });
  // Recorded: the token has done its job.
  if (response.ok) await dropToken(env, who);
  return new Response(response.body, { status: response.status, headers: passthroughHeaders(response) });
}

/** Exactly `upstream_repo_id` and `installation_id`, each a GitHub ID, or null. */
function linkBody(text: string): { upstream_repo_id: number; installation_id: number } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const fields = parsed as Record<string, unknown>;
  if (Object.keys(fields).sort().join() !== "installation_id,upstream_repo_id") return null;
  const id = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
  if (!id(fields.upstream_repo_id) || !id(fields.installation_id)) return null;
  return { upstream_repo_id: fields.upstream_repo_id as number, installation_id: fields.installation_id as number };
}
