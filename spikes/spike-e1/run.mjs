#!/usr/bin/env node
// Spike E1 runner: can one App with Metadata read, Contents read and Pull requests
// write fork a user's repository into podsterdev and open a pull request from the fork?
// Plan: docs/spikes/spike-e1-plan.md. Holds no IDs or names: everything comes from
// ~/.podster/existing-repo-e1/ (written by scripts/wizards/existing-repo-e1.sh).
//
//   node spikes/spike-e1/run.mjs <public|private> <log-file>
//   node spikes/spike-e1/run.mjs cleanup <log-file>     # removes forks/PRs it recorded
//
// Every non-GET request passes a guard that allows only the plan's Guard table.
// Every log line passes a redactor (key, JWTs, tokens, owner and repository names).

import { createSign } from "node:crypto";
import { readFileSync, appendFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

const DIR = join(homedir(), ".podster", "existing-repo-e1");
const ORG = "podsterdev";
const API = "https://api.github.com";

function loadEnv() {
  const env = {};
  for (const line of readFileSync(join(DIR, "e1.env"), "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!m) continue;
    env[m[1]] = m[2].replace(/^'(.*)'$/, "$1").replace(/^"(.*)"$/, "$1");
  }
  return env;
}

const E = loadEnv();
// The App's permissions the run expects, exactly. Rerun 2026-11-30: the owner added
// Repository creation write after the first run's stop; Administration stays off.
const EXPECTED_PERMS = { contents: "read", metadata: "read", pull_requests: "write", repository_creation: "write" };
const samePerms = (p) =>
  !!p &&
  Object.keys(p).length === Object.keys(EXPECTED_PERMS).length &&
  Object.entries(EXPECTED_PERMS).every(([k, v]) => p[k] === v);
const KEY = readFileSync(join(DIR, "app.pem"), "utf8");
const [mode, logFile] = process.argv.slice(2);
if (!["public", "private", "cleanup"].includes(mode) || !logFile) {
  console.error("usage: run.mjs <public|private|cleanup> <log-file>");
  process.exit(2);
}

// ---------- redaction ----------
const secrets = new Set();
const names = [
  [E.E1_PUBLIC_REPO, "<public>"],
  [E.E1_PRIVATE_REPO, "<private>"],
  [E.E1_PUBLIC_REPO.split("/")[1], "<public-name>"],
  [E.E1_PRIVATE_REPO.split("/")[1], "<private-name>"],
  [E.E1_TEST_OWNER, "<test-owner>"],
];
let fixtureLogin = null;
function redact(s) {
  let out = String(s);
  for (const v of secrets) if (v) out = out.split(v).join("<secret>");
  out = out.replace(/-----BEGIN[\s\S]*?-----END[^-]*-----/g, "<key>");
  out = out.replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "<jwt>");
  out = out.replace(/gh[opsu]_[A-Za-z0-9]{20,}/g, "<token>");
  for (const [v, r] of names) if (v) out = out.split(v).join(r);
  if (fixtureLogin) out = out.split(fixtureLogin).join("<fixture-login>");
  return out;
}
function log(obj) {
  const line = redact(JSON.stringify({ t: new Date().toISOString(), ...obj }));
  appendFileSync(logFile, line + "\n");
  console.log(line);
}

// ---------- tokens ----------
function b64url(x) {
  return Buffer.from(x).toString("base64url");
}
function appJwt() {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64url(JSON.stringify({ iat: now - 30, exp: now + 9 * 60, iss: E.E1_APP_ID }));
  const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(KEY).toString("base64url");
  const jwt = `${head}.${body}.${sig}`;
  secrets.add(jwt);
  return jwt;
}
function fixtureToken() {
  const t = execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim();
  secrets.add(t);
  return t;
}

// ---------- guard ----------
const DATE = E.E1_DATE;
const SOURCES = [E.E1_PUBLIC_REPO, E.E1_PRIVATE_REPO];
const FORKS = [`${ORG}/e1-fork-public-${DATE}`, `${ORG}/e1-fork-private-${DATE}`];
const openedPrs = new Set(); // "source#number" opened by this run
const defaultBranches = {}; // source -> default branch, read in preflight
const reEscape = (x) => x.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const isClosedOnly = (b) => b && Object.keys(b).length === 1 && b.state === "closed";

function guard(who, method, path, body) {
  if (method === "GET") return;
  const ok = (() => {
    if (who === "jwt")
      return (
        method === "POST" &&
        [E.E1_PODSTERDEV_INSTALLATION_ID, E.E1_TEST_INSTALLATION_ID].some(
          (id) => path === `/app/installations/${id}/access_tokens`,
        )
      );
    const app = who === "src" || who === "dest";
    for (const s of SOURCES) {
      if (app && method === "POST" && path === `/repos/${s}/forks`) return true;
      if (app && method === "POST" && path === `/repos/${s}/pulls`) return true;
      const pm = path.match(new RegExp(`^/repos/${reEscape(s)}/pulls/(\\d+)$`));
      if (pm && method === "PATCH" && isClosedOnly(body)) {
        if (app) return true;
        if (who === "fixture") return openedPrs.has(`${s}#${pm[1]}`);
      }
      const cm = path.match(new RegExp(`^/repos/${reEscape(s)}/contents/e1-upstream-(\\d+)\\.md$`));
      if (cm && who === "fixture" && method === "PUT" && body?.branch && defaultBranches[s] === body.branch)
        return true;
    }
    for (const f of FORKS) {
      if ((app || who === "fixture") && method === "POST" && path === `/repos/${f}/merge-upstream`) return true;
      if ((app || who === "fixture") && method === "DELETE" && path === `/repos/${f}`) return true;
      if (who === "fixture" && method === "POST" && path === `/repos/${f}/git/refs`)
        return /^refs\/heads\/podster\/pr\/e1-\d+$/.test(body?.ref ?? "");
      const cm = path.match(new RegExp(`^/repos/${reEscape(f)}/contents/e1-change-(\\d+)\\.md$`));
      if (cm && who === "fixture" && method === "PUT") return body?.branch === `podster/pr/e1-${cm[1]}`;
    }
    return false;
  })();
  if (!ok) {
    log({ guard: "REFUSED", who, method, path });
    throw new Error(`guard refused ${method} ${redact(path)} as ${who}`);
  }
}

// ---------- http ----------
const tokens = {};
async function call(who, method, path, body) {
  guard(who, method, path, body);
  const send = body;
  const auth = who === "jwt" ? `Bearer ${appJwt()}` : `Bearer ${tokens[who]}`;
  const res = await fetch(API + path, {
    method,
    headers: {
      Authorization: auth,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "podster-spike-e1",
      ...(send ? { "Content-Type": "application/json" } : {}),
    },
    body: send ? JSON.stringify(send) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {}
  const accepted = res.headers.get("x-accepted-github-permissions");
  const entry = { who, method, path, status: res.status, accepted };
  if (res.status >= 400) entry.message = json?.message;
  return { status: res.status, json, accepted, entry };
}

// ---------- run ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = { mode, steps: {} };
const rec = (step, r, extra = {}) => {
  log({ step, ...r.entry, ...extra });
  (results.steps[step] ??= []).push({ ...r.entry, ...extra });
};

async function mintTokens(strict = true) {
  for (const [name, id] of [
    ["dest", E.E1_PODSTERDEV_INSTALLATION_ID],
    ["src", E.E1_TEST_INSTALLATION_ID],
  ]) {
    const r = await call("jwt", "POST", `/app/installations/${id}/access_tokens`);
    rec(`tokens.${name}`, r, { permissions: r.json?.permissions, repository_selection: r.json?.repository_selection });
    if (r.status !== 201) throw new Error(`token ${name} ${r.status}`);
    if (strict && !samePerms(r.json?.permissions)) throw new Error(`token ${name} permissions differ; stop`);
    tokens[name] = r.json.token;
    secrets.add(r.json.token);
  }
  tokens.fixture = fixtureToken();
  const me = await call("fixture", "GET", "/user");
  fixtureLogin = me.json?.login ?? null;
}

async function cleanup(kind) {
  const fork = `${ORG}/e1-fork-${kind}-${DATE}`;
  const r = await call("fixture", "GET", `/repos/${fork}`);
  rec(`cleanup.${kind}.fork-before`, r);
  if (r.status === 200) {
    const d = await call("fixture", "DELETE", `/repos/${fork}`);
    rec(`cleanup.${kind}.fixture-delete`, d);
    const g = await call("fixture", "GET", `/repos/${fork}`);
    rec(`cleanup.${kind}.fork-after`, g);
  }
}

async function run(kind) {
  const source = kind === "public" ? E.E1_PUBLIC_REPO : E.E1_PRIVATE_REPO;
  const forkName = `e1-fork-${kind}-${DATE}`;
  const fork = `${ORG}/${forkName}`;
  const n = Math.floor(Date.now() / 1000);
  let stop = null;

  // 0. preflight
  let r = await call("jwt", "GET", "/app");
  rec("0.app", r, { idMatches: String(r.json?.id) === E.E1_APP_ID, permissions: r.json?.permissions });
  if (!samePerms(r.json?.permissions)) throw new Error("App permissions differ from expected; stop");
  r = await call("jwt", "GET", "/app/installations");
  rec("0.installations", r, {
    installations: (r.json ?? []).map((i) => ({
      account_type: i.account?.type,
      is_org: i.account?.login === ORG,
      repository_selection: i.repository_selection,
      suspended: !!i.suspended_at,
      permissions: i.permissions,
    })),
  });
  if (!(r.json ?? []).every((i) => samePerms(i.permissions)))
    throw new Error("an installation's permissions differ from expected; stop");
  await mintTokens();
  r = await call("src", "GET", `/repos/${source}`);
  const SOURCE_ID = r.json?.id;
  const defaultBranch = r.json?.default_branch;
  defaultBranches[source] = defaultBranch;
  rec("0.source", r, {
    default_branch: defaultBranch,
    private: r.json?.private,
    visibility: r.json?.visibility,
    allow_forking: r.json?.allow_forking,
    owner_type: r.json?.owner?.type,
  });
  if (r.status !== 200 || r.json.private !== (kind === "private")) throw new Error("source preflight failed");
  r = await call("fixture", "GET", `/orgs/${ORG}`);
  rec("0.org", r, { plan: r.json?.plan?.name });
  if (kind === "private" && r.json?.plan?.name !== "team") throw new Error("podsterdev plan is not team");
  r = await call("dest", "GET", `/repos/${fork}`);
  rec("0.fork-absent", r);
  if (r.status !== 404) throw new Error("fork already exists");

  // 1. fork
  const forkBody = { organization: ORG, name: forkName, default_branch_only: true };
  let forkedWith = null;
  const t0 = Date.now();
  for (const who of ["src", "dest"]) {
    r = await call(who, "POST", `/repos/${source}/forks`, forkBody);
    rec("1.fork", r, { full_name: r.json?.full_name, id_present: !!r.json?.id });
    if (r.status === 202) {
      forkedWith = who;
      break;
    }
  }
  if (!forkedWith) {
    stop = "fork refused with both tokens";
    results.stop = stop;
    return results;
  }
  let readable = false;
  while (Date.now() - t0 < 5 * 60 * 1000) {
    const a = await call("dest", "GET", `/repos/${fork}`);
    rec("1.poll", a);
    const b = a.status === 200 ? await call("dest", "GET", `/repos/${fork}/branches/${defaultBranch}`) : null;
    if (b) rec("1.poll-branch", b);
    if (a.status === 200 && b?.status === 200) {
      readable = true;
      rec("1.readable", a, { seconds: Math.round((Date.now() - t0) / 1000), branchStatus: b.status });
      break;
    }
    await sleep(5000);
  }
  if (!readable) {
    results.stop = "fork not readable within 5 minutes";
    return results;
  }

  // 2. parent
  r = await call("dest", "GET", `/repos/${fork}`);
  const f = r.json ?? {};
  const visOk = f.private === (kind === "private");
  rec("2.parent", r, {
    fork: f.fork,
    parentIdMatches: f.parent?.id === SOURCE_ID,
    sourceIdMatches: f.source?.id === SOURCE_ID,
    private: f.private,
    visibility: f.visibility,
    ownerIsOrg: f.owner?.login === ORG,
    default_branch: f.default_branch,
  });
  if (!visOk) {
    results.stop = "fork visibility differs from source";
    await cleanup(kind);
    return results;
  }

  // 3. merge upstream
  r = await call("fixture", "PUT", `/repos/${source}/contents/e1-upstream-${n}.md`, {
    message: `Spike E1 upstream ${n}`,
    content: Buffer.from(`Spike E1 upstream ${n}\n`).toString("base64"),
    branch: defaultBranch,
  });
  const upstreamSha = r.json?.commit?.sha;
  rec("3.1.upstream-commit", r, { sha: upstreamSha });
  r = await call("dest", "POST", `/repos/${fork}/merge-upstream`, { branch: defaultBranch });
  rec("3.2.merge-upstream.app", r, { merge_type: r.json?.merge_type });
  if (r.status !== 200) {
    const fx = await call("fixture", "POST", `/repos/${fork}/merge-upstream`, { branch: defaultBranch });
    rec("3.2.merge-upstream.fixture", fx, { merge_type: fx.json?.merge_type });
  }
  r = await call("dest", "GET", `/repos/${fork}/branches/${defaultBranch}`);
  const forkHead = r.json?.commit?.sha;
  rec("3.3.fork-head", r, { headIsUpstreamCommit: forkHead === upstreamSha });

  // 4. pull request
  const branch = `podster/pr/e1-${n}`;
  r = await call("fixture", "POST", `/repos/${fork}/git/refs`, { ref: `refs/heads/${branch}`, sha: forkHead });
  rec("4.1.ref", r);
  r = await call("fixture", "PUT", `/repos/${fork}/contents/e1-change-${n}.md`, {
    message: `Spike E1 change ${n}`,
    content: Buffer.from(`Spike E1 change ${n}\n`).toString("base64"),
    branch,
  });
  const changeSha = r.json?.commit?.sha;
  rec("4.1.change-commit", r, { sha: changeSha });
  const prBody = {
    title: "Spike E1 test",
    head: `${ORG}:${branch}`,
    base: defaultBranch,
    body: "Spike E1. Safe to close.",
    maintainer_can_modify: false,
  };
  let pr = null;
  let prWith = null;
  for (const who of ["src", "dest"]) {
    r = await call(who, "POST", `/repos/${source}/pulls`, prBody);
    rec("4.2.pull", r, { number: r.json?.number });
    if (r.status === 201) {
      pr = r.json.number;
      prWith = who;
      openedPrs.add(`${source}#${pr}`);
      break;
    }
  }
  if (pr) {
    r = await call(prWith, "GET", `/repos/${source}/pulls/${pr}`);
    const p = r.json ?? {};
    rec("4.3.read", r, {
      userIsBot: p.user?.login === `${E.E1_APP_SLUG}[bot]`,
      userType: p.user?.type,
      headRepoIsFork: p.head?.repo?.full_name === fork,
      headShaMatches: p.head?.sha === changeSha,
      maintainer_can_modify: p.maintainer_can_modify,
      state: p.state,
    });
    r = await call(prWith, "PATCH", `/repos/${source}/pulls/${pr}`, { state: "closed" });
    rec("4.4.close", r, { state: r.json?.state });
    if (r.status !== 200) {
      const fx = await call("fixture", "PATCH", `/repos/${source}/pulls/${pr}`, { state: "closed" });
      rec("cleanup.pr-close.fixture", fx, { state: fx.json?.state });
    }
  } else {
    results.stop = "pull request refused with both tokens";
  }

  // 5. delete
  r = await call("dest", "DELETE", `/repos/${fork}`);
  rec("5.delete.app", r);
  if (r.status !== 204) await cleanup(kind);
  r = await call("dest", "GET", `/repos/${fork}`);
  rec("5.gone", r);
  if (pr) {
    r = await call("src", "GET", `/repos/${source}/pulls/${pr}`);
    rec("5.pr-state", r, { state: r.json?.state });
  }
  return results;
}

try {
  if (mode === "cleanup") {
    await mintTokens(false); // clean-up only reads and deletes forks with the fixture
    for (const k of ["public", "private"]) await cleanup(k);
  } else {
    const out = await run(mode);
    log({ done: mode, stop: out.stop ?? null });
  }
} catch (e) {
  log({ error: redact(e.message) });
  process.exitCode = 1;
}
