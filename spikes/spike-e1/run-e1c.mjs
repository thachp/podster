#!/usr/bin/env node
// Spike E1c runner: can an App installation on podsterdev alone (T_dest) fork a public
// repository that the App's installation on the source account does NOT cover, and can
// T_src then open a pull request on that repository? Public only.
// Results: docs/spikes/spike-e1-results.md, section "E1c". Holds no IDs or names:
// everything comes from ~/.podster/existing-repo-e1/ (scripts/wizards/existing-repo-e1.sh).
//
//   node spikes/spike-e1/run-e1c.mjs run <log-file> <yyyymmdd> [e1c|e1d]
//   node spikes/spike-e1/run-e1c.mjs cleanup <log-file> <yyyymmdd> [e1c|e1d]
//
// Variant e1d (spike E1d): the same, after the owner uninstalled the App from the test
// account. Preflight requires podsterdev's installation to be the only one; only T_dest
// is minted; there is no T_src, and steps 1's T_src reads and 3 (pull request) are skipped.
// The guard then refuses every T_src call and every fork ref/commit write. Names below use
// the variant in place of "e1c".
//
// Writes allowed by the guard, and nothing else:
//   JWT      POST /app/installations/{dest|src}/access_tokens
//   fixture  POST /orgs/{test-owner}/repos           name podster-e1c-public-<date>, public, auto_init
//   T_dest   POST /repos/{e1c source}/forks          into podsterdev as e1c-fork-public-<date>
//   fixture  POST /repos/{e1c fork}/git/refs         refs/heads/podster/pr/e1c-<n> only
//   fixture  PUT  /repos/{e1c fork}/contents/e1c-change-<n>.md on that branch only
//   T_src    POST /repos/{e1c source}/pulls
//   T_src, then fixture  PATCH /repos/{e1c source}/pulls/{n}  {"state":"closed"} only
//   fixture  DELETE /repos/{e1c fork}, DELETE /repos/{e1c source}

import { createSign } from "node:crypto";
import { readFileSync, appendFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

const DIR = join(homedir(), ".podster", "existing-repo-e1");
const ORG = "podsterdev";
const API = "https://api.github.com";
const E = Object.fromEntries(
  readFileSync(join(DIR, "e1.env"), "utf8")
    .split("\n")
    .map((l) => l.match(/^([A-Z0-9_]+)='?(.*?)'?$/))
    .filter(Boolean)
    .map((m) => [m[1], m[2]]),
);
const KEY = readFileSync(join(DIR, "app.pem"), "utf8");
const [mode, logFile, DATE, VARIANT = "e1c"] = process.argv.slice(2);
if (!["run", "cleanup"].includes(mode) || !logFile || !/^\d{8}$/.test(DATE ?? "") || !["e1c", "e1d"].includes(VARIANT)) {
  console.error("usage: run-e1c.mjs <run|cleanup> <log-file> <yyyymmdd> [e1c|e1d]");
  process.exit(2);
}
const OWNER = E.E1_TEST_OWNER;
const E1D = VARIANT === "e1d";
const SOURCE_NAME = `podster-${VARIANT}-public-${DATE}`;
const SOURCE = `${OWNER}/${SOURCE_NAME}`;
const FORK_NAME = `${VARIANT}-fork-public-${DATE}`;
const FORK = `${ORG}/${FORK_NAME}`;

// ---------- redaction ----------
const secrets = new Set();
let fixtureLogin = null;
function redact(s) {
  let out = String(s);
  for (const v of secrets) if (v) out = out.split(v).join("<secret>");
  out = out.replace(/-----BEGIN[\s\S]*?-----END[^-]*-----/g, "<key>");
  out = out.replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "<jwt>");
  out = out.replace(/gh[opsu]_[A-Za-z0-9]{20,}/g, "<token>");
  out = out.split(SOURCE).join(`<${VARIANT}-source>`);
  for (const id of [E.E1_PODSTERDEV_INSTALLATION_ID, E.E1_TEST_INSTALLATION_ID, E.E1_APP_ID])
    if (id) out = out.split(id).join("<id>");
  if (OWNER) out = out.split(OWNER).join("<test-owner>");
  if (fixtureLogin) out = out.split(fixtureLogin).join("<fixture-login>");
  return out;
}
function log(obj) {
  const line = redact(JSON.stringify({ t: new Date().toISOString(), ...obj }));
  appendFileSync(logFile, line + "\n");
  console.log(line);
}

// ---------- guard ----------
const opened = new Set();
let createdHere = false; // the run cleans up only what it created
let prPosts = 0; // T_src may try exactly one pull request
const SOURCE_DESCRIPTION = `Spike ${E1D ? "E1d" : "E1c"} throwaway. Safe to delete.`;
const closedOnly = (b) => b && Object.keys(b).length === 1 && b.state === "closed";
function guard(who, method, path, body) {
  if (method === "GET") return;
  const ok = (() => {
    if (who === "jwt")
      return (
        method === "POST" &&
        (E1D ? [E.E1_PODSTERDEV_INSTALLATION_ID] : [E.E1_PODSTERDEV_INSTALLATION_ID, E.E1_TEST_INSTALLATION_ID]).some(
          (id) => path === `/app/installations/${id}/access_tokens`,
        )
      );
    if (who === "fixture") {
      if (method === "POST" && path === `/orgs/${OWNER}/repos`)
        return body?.name === SOURCE_NAME && body.private === false && body.auto_init === true;
      if (E1D && method !== "DELETE") return false;
      if (method === "POST" && path === `/repos/${FORK}/git/refs`)
        return /^refs\/heads\/podster\/pr\/e1c-\d+$/.test(body?.ref ?? "");
      const cm = path.match(/^\/repos\/([^/]+)\/([^/]+)\/contents\/e1c-change-(\d+)\.md$/);
      if (method === "PUT" && cm && `${cm[1]}/${cm[2]}` === FORK) return body?.branch === `podster/pr/e1c-${cm[3]}`;
      const pm = path.match(/^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)$/);
      if (method === "PATCH" && pm && `${pm[1]}/${pm[2]}` === SOURCE) return closedOnly(body) && opened.has(pm[3]);
      if (method === "DELETE") return path === `/repos/${FORK}` || path === `/repos/${SOURCE}`;
      return false;
    }
    if (who === "dest") return method === "POST" && path === `/repos/${SOURCE}/forks`;
    if (who === "src" && !E1D) {
      if (method === "POST" && path === `/repos/${SOURCE}/pulls`) return prPosts++ === 0;
      const pm = path.match(/^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)$/);
      return method === "PATCH" && pm && `${pm[1]}/${pm[2]}` === SOURCE && closedOnly(body) && opened.has(pm[3]);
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
function appJwt() {
  const now = Math.floor(Date.now() / 1000);
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${enc({ alg: "RS256", typ: "JWT" })}.${enc({ iat: now - 30, exp: now + 540, iss: E.E1_APP_ID })}`;
  const jwt = `${unsigned}.${createSign("RSA-SHA256").update(unsigned).sign(KEY).toString("base64url")}`;
  secrets.add(jwt);
  return jwt;
}
async function call(who, method, path, body) {
  guard(who, method, path, body);
  const res = await fetch(API + path, {
    method,
    headers: {
      Authorization: `Bearer ${who === "jwt" ? appJwt() : tokens[who]}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "podster-spike-e1c",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {}
  return { status: res.status, json, accepted: res.headers.get("x-accepted-github-permissions") };
}
function rec(step, who, method, path, r, extra = {}) {
  log({ step, who, method, path, status: r.status, accepted: r.accepted, ...(r.status >= 400 ? { message: r.json?.message } : {}), ...extra });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function tokensAndPreflight() {
  let r = await call("jwt", "GET", "/app");
  rec("0.app", "jwt", "GET", "/app", r, { permissions: r.json?.permissions });
  r = await call("jwt", "GET", "/app/installations");
  const inst = (r.json ?? []).map((i) => ({
    is_org: i.account?.login === ORG,
    isPodsterdevId: String(i.id) === E.E1_PODSTERDEV_INSTALLATION_ID,
    repository_selection: i.repository_selection,
    suspended: !!i.suspended_at,
    permissions: i.permissions,
  }));
  rec("0.installations", "jwt", "GET", "/app/installations", r, { count: inst.length, installations: inst });
  if (E1D && !(r.status === 200 && inst.length === 1 && inst[0].is_org && inst[0].isPodsterdevId))
    throw new Error("E1d preflight: podsterdev's installation is not the only one; stop");
  const mint = [["dest", E.E1_PODSTERDEV_INSTALLATION_ID]];
  if (!E1D) mint.push(["src", E.E1_TEST_INSTALLATION_ID]);
  for (const [name, id] of mint) {
    r = await call("jwt", "POST", `/app/installations/${id}/access_tokens`);
    rec(`tokens.${name}`, "jwt", "POST", `/app/installations/${id}/access_tokens`, r, {
      permissions: r.json?.permissions,
      repository_selection: r.json?.repository_selection,
    });
    if (r.status !== 201) throw new Error(`token ${name} ${r.status}`);
    tokens[name] = r.json.token;
    secrets.add(r.json.token);
  }
  tokens.fixture = execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim();
  secrets.add(tokens.fixture);
  fixtureLogin = (await call("fixture", "GET", "/user")).json?.login ?? null;
}

// Is this the e1c source this tool makes: right owner and name, public, not a fork,
// our description, created on DATE (UTC, or the next UTC day for a late local run)?
function isOurSource(j) {
  if (!j) return false;
  const created = (j.created_at ?? "").slice(0, 10).replaceAll("-", "");
  const next = new Date(`${DATE.slice(0, 4)}-${DATE.slice(4, 6)}-${DATE.slice(6)}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const nextDay = next.toISOString().slice(0, 10).replaceAll("-", "");
  return (
    j.full_name === SOURCE &&
    j.fork === false &&
    j.private === false &&
    j.description === SOURCE_DESCRIPTION &&
    (created === DATE || created === nextDay)
  );
}

// Deletes only repositories this tool made: the fork only when its parent is our source
// by ID, and the source only when isOurSource holds. Anything else is left and reported.
async function cleanup() {
  const src = await call("fixture", "GET", `/repos/${SOURCE}`);
  rec("cleanup.source.before", "fixture", "GET", `/repos/${SOURCE}`, src);
  const sourceOk = src.status === 200 && isOurSource(src.json);
  const sourceId = sourceOk ? src.json.id : null;
  if (src.status === 200 && !sourceOk) log({ step: "cleanup.source", refused: "not a repository this tool made" });

  let r = await call("fixture", "GET", `/repos/${FORK}`);
  rec("cleanup.fork.before", "fixture", "GET", `/repos/${FORK}`, r);
  if (r.status === 200) {
    const f = r.json;
    if (sourceId !== null && f.fork === true && f.parent?.id === sourceId && f.owner?.login === ORG) {
      r = await call("fixture", "DELETE", `/repos/${FORK}`);
      rec("cleanup.fork.delete", "fixture", "DELETE", `/repos/${FORK}`, r);
    } else {
      log({ step: "cleanup.fork", refused: "parent is not this tool's source by ID; left for a person" });
    }
    r = await call("fixture", "GET", `/repos/${FORK}`);
    rec("cleanup.fork.after", "fixture", "GET", `/repos/${FORK}`, r);
  }

  if (sourceOk) {
    r = await call("fixture", "DELETE", `/repos/${SOURCE}`);
    rec("cleanup.source.delete", "fixture", "DELETE", `/repos/${SOURCE}`, r);
    r = await call("fixture", "GET", `/repos/${SOURCE}`);
    rec("cleanup.source.after", "fixture", "GET", `/repos/${SOURCE}`, r);
  }
}

async function run() {
  await tokensAndPreflight();
  // Preconditions: neither the source nor the fork exists yet.
  for (const repo of [SOURCE, FORK]) {
    const r = await call("fixture", "GET", `/repos/${repo}`);
    rec("0.absent", "fixture", "GET", `/repos/${repo}`, r);
    if (r.status !== 404) throw new Error(`${VARIANT} repository already exists`);
  }
  // 1. fixture creates the public source.
  let r = await call("fixture", "POST", `/orgs/${OWNER}/repos`, {
    name: SOURCE_NAME,
    private: false,
    auto_init: true,
    description: SOURCE_DESCRIPTION,
  });
  rec("1.create-source", "fixture", "POST", `/orgs/${OWNER}/repos`, r, { private: r.json?.private });
  if (r.status !== 201) throw new Error("source not created");
  createdHere = true;
  const SOURCE_ID = r.json.id;
  const defaultBranch = r.json.default_branch;
  // Source must be outside T_src's installation.
  if (!E1D) {
  r = await call("src", "GET", `/repos/${SOURCE}`);
  rec("1.src-sees-source", "src", "GET", `/repos/${SOURCE}`, r);
  r = await call("src", "GET", "/installation/repositories");
  rec("1.src-installation-repos", "src", "GET", "/installation/repositories", r, {
    total_count: r.json?.total_count,
    includesSource: (r.json?.repositories ?? []).some((x) => x.id === SOURCE_ID),
  });
  }
  // 2. fork with T_dest only.
  const t0 = Date.now();
  r = await call("dest", "POST", `/repos/${SOURCE}/forks`, {
    organization: ORG,
    name: FORK_NAME,
    default_branch_only: true,
  });
  rec("2.fork", "dest", "POST", `/repos/${SOURCE}/forks`, r, { full_name: r.json?.full_name });
  if (r.status !== 202) return log({ done: VARIANT, result: "fork refused" });
  let f = null;
  while (Date.now() - t0 < 5 * 60 * 1000) {
    const a = await call("dest", "GET", `/repos/${FORK}`);
    const b = a.status === 200 ? await call("dest", "GET", `/repos/${FORK}/branches/${defaultBranch}`) : null;
    rec("2.poll", "dest", "GET", `/repos/${FORK}`, a, { branchStatus: b?.status ?? null });
    if (a.status === 200 && b?.status === 200) {
      f = a.json;
      break;
    }
    await sleep(5000);
  }
  if (!f) return log({ done: VARIANT, result: "fork not readable in 5 minutes" });
  log({
    step: "2.parent",
    seconds: Math.round((Date.now() - t0) / 1000),
    fork: f.fork,
    parentIdMatches: f.parent?.id === SOURCE_ID,
    sourceIdMatches: f.source?.id === SOURCE_ID,
    private: f.private,
    visibility: f.visibility,
    ownerIsOrg: f.owner?.login === ORG,
  });
  if (E1D) return log({ done: VARIANT });
  // 3. pull request with T_src, expected to fail.
  const n = Math.floor(Date.now() / 1000);
  const branch = `podster/pr/e1c-${n}`;
  r = await call("dest", "GET", `/repos/${FORK}/branches/${defaultBranch}`);
  const head = r.json?.commit?.sha;
  r = await call("fixture", "POST", `/repos/${FORK}/git/refs`, { ref: `refs/heads/${branch}`, sha: head });
  rec("3.ref", "fixture", "POST", `/repos/${FORK}/git/refs`, r);
  r = await call("fixture", "PUT", `/repos/${FORK}/contents/e1c-change-${n}.md`, {
    message: `Spike E1c change ${n}`,
    content: Buffer.from(`Spike E1c change ${n}\n`).toString("base64"),
    branch,
  });
  rec("3.commit", "fixture", "PUT", `/repos/${FORK}/contents/e1c-change-${n}.md`, r);
  r = await call("src", "POST", `/repos/${SOURCE}/pulls`, {
    title: "Spike E1c test",
    head: `${ORG}:${branch}`,
    base: defaultBranch,
    body: "Spike E1c. Safe to close.",
    maintainer_can_modify: false,
  });
  rec("3.pull.src", "src", "POST", `/repos/${SOURCE}/pulls`, r, { number: r.json?.number ?? null });
  if (r.status === 201) {
    const num = String(r.json.number);
    opened.add(num);
    const c = await call("src", "PATCH", `/repos/${SOURCE}/pulls/${num}`, { state: "closed" });
    rec("3.close.src", "src", "PATCH", `/repos/${SOURCE}/pulls/${num}`, c);
    if (c.status !== 200) {
      const fx = await call("fixture", "PATCH", `/repos/${SOURCE}/pulls/${num}`, { state: "closed" });
      rec("3.close.fixture", "fixture", "PATCH", `/repos/${SOURCE}/pulls/${num}`, fx);
    }
  }
  log({ done: "e1c" });
}

try {
  if (mode === "run") {
    try {
      await run();
    } finally {
      if (createdHere) await cleanup();
    }
  } else {
    await tokensAndPreflight();
    await cleanup();
  }
} catch (e) {
  log({ error: redact(e.message) });
  process.exitCode = 1;
}
