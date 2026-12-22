#!/usr/bin/env node
// F-6 spikes S1–S3 (docs/spec/AGENT-TOKEN-RULESETS.md, section 4): what GitHub does with the three proposed
// rulesets, `podster-branches`, `podster-tasks` and `podster-tags`, against a real agent-token App token, and
// whether a `default_branch_only` fork carries the upstream's tags. Nothing builds on this file.
//
//   F6_ORG=<org> F6_CONFIRM_ORG=<org> F6_PROVISION_APP_ID=<id> F6_AGENT_APP_ID=<id> F6_MERGE_APP_ID=<id> \
//     node spike.mjs
//
// Keys are read from F6_KEY_DIR (default ~/.podster/m5-staging): provision.pem, agent.pem, merge.pem.
// It creates three public repositories named spike-f6-<date>-<rand>-{rules,up,fork} and deletes nothing.
//
// Tokens and keys are never printed or written. Results hold status codes, GitHub's own messages and git's
// refusal lines, with anything shaped like a token removed.

import { createPrivateKey, createSign, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { childEnv } from "../../e2e/child-env.mjs";

const API = "https://api.github.com";

export function appJwt(appId, pem, now = Math.floor(Date.now() / 1000)) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const body = `${enc({ alg: "RS256", typ: "JWT" })}.${enc({ iat: now - 60, exp: now + 540, iss: String(appId) })}`;
  const sig = createSign("RSA-SHA256").update(body).sign(createPrivateKey(pem)).toString("base64url");
  return `${body}.${sig}`;
}

// The organization runs only if the caller repeats its name exactly, so a typo can't point this elsewhere.
export function orgAllowed(org, confirm) {
  return typeof org === "string" && /^[A-Za-z0-9-]+$/.test(org) && confirm === org;
}

export function repoBase(date = new Date(), rand = randomBytes(2).toString("hex")) {
  return `spike-f6-${date.toISOString().slice(0, 10).replace(/-/g, "")}-${rand}`;
}

// Anything shaped like a GitHub token or a JWT is cut from text before it is recorded.
export function scrub(text) {
  return String(text ?? "")
    .replace(/\b(gh[pousr]|github_pat)_[A-Za-z0-9_]+/g, "[token]")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[jwt]");
}

const integration = (appId) => [{ actor_id: Number(appId), actor_type: "Integration", bypass_mode: "always" }];

// The three rulesets of AGENT-TOKEN-RULESETS.md section 2, as POST /repos/{owner}/{repo}/rulesets takes them.
export function podsterTags(include = ["~ALL"]) {
  return {
    name: "podster-tags",
    target: "tag",
    enforcement: "active",
    conditions: { ref_name: { include, exclude: [] } },
    bypass_actors: [],
    rules: [{ type: "creation" }, { type: "update", parameters: { update_allows_fetch_and_merge: false } }, { type: "deletion" }],
  };
}

export function podsterBranches(mergeAppId) {
  return {
    name: "podster-branches",
    target: "branch",
    enforcement: "active",
    conditions: { ref_name: { include: ["~ALL"], exclude: ["refs/heads/podster/*"] } },
    bypass_actors: integration(mergeAppId),
    rules: [
      { type: "creation" },
      { type: "update", parameters: { update_allows_fetch_and_merge: false } },
      { type: "deletion" },
      { type: "non_fast_forward" },
    ],
  };
}

export function podsterTasks(mergeAppId) {
  return {
    name: "podster-tasks",
    target: "branch",
    enforcement: "active",
    conditions: { ref_name: { include: ["refs/heads/podster/*"], exclude: [] } },
    bypass_actors: integration(mergeAppId),
    rules: [{ type: "non_fast_forward" }, { type: "deletion" }],
  };
}

// What a read-back must show for a ruleset to count as made as sent.
export function readsBackAsSent(sent, got) {
  if (!got) return false;
  const types = (r) => (r.rules ?? []).map((x) => x.type).sort().join(",");
  const bypass = (r) => JSON.stringify((r.bypass_actors ?? []).map((b) => [b.actor_id, b.actor_type, b.bypass_mode]));
  return (
    got.name === sent.name &&
    got.target === sent.target &&
    got.enforcement === "active" &&
    JSON.stringify(got.conditions?.ref_name?.include) === JSON.stringify(sent.conditions.ref_name.include) &&
    JSON.stringify(got.conditions?.ref_name?.exclude ?? []) === JSON.stringify(sent.conditions.ref_name.exclude) &&
    types(got) === types(sent) &&
    bypass(got) === bypass(sent)
  );
}

async function gh(token, method, path, body) {
  const res = await fetch(path.startsWith("http") ? path : `${API}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "f6-spike",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, message: json?.message ? scrub(json.message) : null, accepted: res.headers.get("x-accepted-github-permissions") };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const org = process.env.F6_ORG;
  if (!orgAllowed(org, process.env.F6_CONFIRM_ORG)) throw new Error("Set F6_ORG, and F6_CONFIRM_ORG to the same name.");
  const keyDir = process.env.F6_KEY_DIR ?? join(homedir(), ".podster", "m5-staging");
  const apps = {
    provision: { id: process.env.F6_PROVISION_APP_ID, pem: join(keyDir, "provision.pem") },
    agent: { id: process.env.F6_AGENT_APP_ID, pem: join(keyDir, "agent.pem") },
    merge: { id: process.env.F6_MERGE_APP_ID, pem: join(keyDir, "merge.pem") },
  };
  for (const [name, app] of Object.entries(apps)) if (!app.id) throw new Error(`Set F6_${name.toUpperCase()}_APP_ID.`);

  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  const results = [];
  const minted = [];
  const record = (spike, step, observed) => {
    results.push({ spike, step, ...observed });
    console.log(`[${spike}] ${step}: ${JSON.stringify(observed)}`);
  };
  const work = mkdtempSync(join(process.env.F6_WORK_DIR ?? tmpdir(), "f6-"));
  try {
    await run({ org, apps, record, minted, work });
  } finally {
    const statuses = [];
    for (const token of minted) statuses.push(await gh(token, "DELETE", "/installation/token").then((r) => r.status, () => null));
    record("end", "tokens revoked", { minted: minted.length, statuses });
    rmSync(work, { recursive: true, force: true });
    const out = join(dirname(fileURLToPath(import.meta.url)), "results");
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, `${stamp}.json`), `${JSON.stringify(results, null, 2)}\n`);
    console.log(`results: results/${stamp}.json`);
  }
}

async function run({ org, apps, record, minted, work }) {
  const rec = (spike, step, r, extra = {}) =>
    record(spike, step, { status: r.status, message: r.message, errors: r.status >= 400 ? r.json?.errors : undefined, ...extra });

  // Preflight: each App answers and is installed on the organization; its permissions are recorded.
  for (const [name, app] of Object.entries(apps)) {
    app.jwt = () => appJwt(app.id, readFileSync(app.pem, "utf8"));
    const inst = await gh(app.jwt(), "GET", `/orgs/${org}/installation`);
    if (inst.status !== 200) throw new Error(`${name} App isn't installed on ${org}: ${inst.status} ${inst.message}`);
    app.installation = inst.json.id;
    record("setup", `${name} App installation`, { status: 200, permissions: inst.json.permissions, repository_selection: inst.json.repository_selection });
    // Mints a token; retries while a just-made repository isn't under the installation yet.
    app.token = async (scope, label) => {
      let r;
      for (let tries = 0; tries < 15; tries++) {
        if (tries > 0) await sleep(2000);
        r = await gh(app.jwt(), "POST", `/app/installations/${app.installation}/access_tokens`, scope);
        if (r.status === 201) break;
      }
      record("setup", `mint ${name} token: ${label}`, { status: r.status, message: r.message, granted: r.json?.permissions, accepted: r.accepted ?? undefined });
      if (r.status !== 201) return null;
      minted.push(r.json.token);
      return r.json.token;
    };
  }

  const P = await apps.provision.token(undefined, "whole installation");
  if (!P) return;
  const base = repoBase();
  record("setup", "repository base name", { base });

  const makeRepo = async (suffix) => {
    const name = `${base}-${suffix}`;
    const r = await gh(P, "POST", `/orgs/${org}/repos`, { name, private: false, auto_init: true, description: "F-6 ruleset spike (throwaway)" });
    rec("setup", `provisioning App creates public repository ${name}`, r);
    return r.status === 201 ? { name, id: r.json.id, branch: r.json.default_branch, at: `/repos/${org}/${name}` } : null;
  };

  const repo = await makeRepo("rules");
  if (repo) await rulesAndTokens({ org, apps, repo, P, rec, record, work });
  await forkTags({ org, apps, P, makeRepo, base, rec, record });
}

// S1 and S2, on one repository.
async function rulesAndTokens({ org, apps, repo, P, rec, record, work }) {
  const M = await apps.merge.token({ repositories: [repo.name], permissions: { contents: "write", metadata: "read" } }, "scoped to the rules repository");
  if (!M) return;
  const head = await gh(M, "GET", `${repo.at}/git/ref/heads/${repo.branch}`);
  rec("setup", "merge App reads the default branch head", head);
  const main0 = head.json?.object?.sha;
  // A tag that exists before podster-tags, for the "release on an existing tag" known limit.
  rec("setup", "merge App makes tag pre-existing before any ruleset", await gh(M, "POST", `${repo.at}/git/refs`, { ref: "refs/tags/pre-existing", sha: main0 }));

  // S1: the tag ruleset, with ~ALL first, then the fallback includes.
  const made = {};
  let tagsBody = podsterTags(["~ALL"]);
  let r = await gh(P, "POST", `${repo.at}/rulesets`, tagsBody);
  rec("S1", "provisioning App creates podster-tags, target tag, include ~ALL, no bypass", r, { returned_include: r.json?.conditions?.ref_name?.include, returned_bypass: r.json?.bypass_actors });
  if (r.status !== 201) {
    tagsBody = podsterTags(["refs/tags/*", "refs/tags/**/*"]);
    r = await gh(P, "POST", `${repo.at}/rulesets`, tagsBody);
    rec("S1", "provisioning App creates podster-tags with include refs/tags/* and refs/tags/**/*", r, { returned_include: r.json?.conditions?.ref_name?.include });
  }
  if (r.status === 201) made.tags = { body: tagsBody, id: r.json.id };
  for (const [key, body] of [["branches", podsterBranches(apps.merge.id)], ["tasks", podsterTasks(apps.merge.id)]]) {
    const c = await gh(P, "POST", `${repo.at}/rulesets`, body);
    rec("S2", `provisioning App creates ${body.name}`, c, { returned_include: c.json?.conditions?.ref_name?.include, returned_exclude: c.json?.conditions?.ref_name?.exclude, returned_bypass: c.json?.bypass_actors });
    if (c.status === 201) made[key] = { body, id: c.json.id };
  }
  const readBack = async (label) => {
    const list = await gh(P, "GET", `${repo.at}/rulesets`);
    const each = {};
    for (const m of Object.values(made)) {
      const g = await gh(P, "GET", `${repo.at}/rulesets/${m.id}`);
      each[m.body.name] = {
        status: g.status,
        target: g.json?.target,
        enforcement: g.json?.enforcement,
        include: g.json?.conditions?.ref_name?.include,
        exclude: g.json?.conditions?.ref_name?.exclude,
        rule_types: g.json?.rules?.map((x) => x.type),
        bypass_actors: g.json?.bypass_actors,
        as_sent: readsBackAsSent(m.body, g.json),
      };
    }
    record("S1", label, { status: list.status, listed: Array.isArray(list.json) ? list.json.map((x) => ({ name: x.name, target: x.target, enforcement: x.enforcement })) : null, rulesets: each });
  };
  await readBack("provisioning App reads back the rulesets, straight after creation");

  const A = await apps.agent.token({ repositories: [repo.name], permissions: { contents: "write", pull_requests: "write", metadata: "read" } }, "scoped to the rules repository, as TokenPermissions::AGENT");
  if (!A) return;

  // A local clone the agent token pushes from. Its token reaches git only through GIT_ASKPASS, never argv or disk.
  const git = gitRunner({ org, repo: repo.name, work });
  const cloned = git.run(A, ["clone", "--quiet", git.url, "clone"], work);
  record("setup", "agent token clones the repository", { exit: cloned.exit });
  const dir = join(work, "clone");
  git.local(dir, ["commit", "--allow-empty", "-q", "-m", "c1"]);
  const c1 = git.local(dir, ["rev-parse", "HEAD"]).out;
  git.local(dir, ["commit", "--allow-empty", "-q", "-m", "c2"]);
  const c2 = git.local(dir, ["rev-parse", "HEAD"]).out;
  const push = (spike, step, token, refspec, extra = []) => {
    const p = git.run(token, ["push", "--porcelain", ...extra, "origin", refspec], dir);
    record(spike, step, { exit: p.exit, refused: p.exit !== 0, lines: p.lines });
    return p;
  };

  // S2, tags and releases, with the agent token.
  rec("S2", "agent creates tag agent-api via POST git/refs", await gh(A, "POST", `${repo.at}/git/refs`, { ref: "refs/tags/agent-api", sha: main0 }));
  git.local(dir, ["tag", "agent-push", main0]);
  push("S2", "agent pushes tag agent-push with git push", A, "refs/tags/agent-push");
  rec("S2", "agent creates a published release with new tag_name agent-release", await gh(A, "POST", `${repo.at}/releases`, { tag_name: "agent-release", target_commitish: repo.branch, name: "spike" }));
  const draft = await gh(A, "POST", `${repo.at}/releases`, { tag_name: "agent-draft", target_commitish: repo.branch, name: "spike draft", draft: true });
  rec("S2", "agent creates a draft release with new tag_name agent-draft", draft, { draft: draft.json?.draft });
  if (draft.status === 201) {
    rec("S2", "agent publishes the draft (PATCH draft false), which would create tag agent-draft", await gh(A, "PATCH", `${repo.at}/releases/${draft.json.id}`, { draft: false }));
  }
  rec("S2", "agent creates a release on tag pre-existing, made before podster-tags", await gh(A, "POST", `${repo.at}/releases`, { tag_name: "pre-existing", name: "spike existing" }));
  rec("S2", "merge App creates tag merge-api (podster-tags has no bypass)", await gh(M, "POST", `${repo.at}/git/refs`, { ref: "refs/tags/merge-api", sha: main0 }));

  // S2, branches, with the agent token.
  rec("S2", "agent creates branch other via POST git/refs", await gh(A, "POST", `${repo.at}/git/refs`, { ref: "refs/heads/other", sha: main0 }));
  push("S2", "agent pushes new branch other", A, `${c1}:refs/heads/other`);
  push("S2", `agent pushes a fast-forward to the default branch ${repo.branch}`, A, `${c1}:refs/heads/${repo.branch}`);
  push("S2", "agent pushes new branch podster/pr/x (two segments)", A, `${c1}:refs/heads/podster/pr/x`);
  push("S2", "agent pushes new branch podster/x", A, `${c1}:refs/heads/podster/x`);
  push("S2", "agent fast-forwards podster/x", A, `${c2}:refs/heads/podster/x`);
  push("S2", "agent force-pushes podster/x back to c1", A, `+${c1}:refs/heads/podster/x`);
  rec("S2", "agent force-updates podster/x to c1 via PATCH git/refs", await gh(A, "PATCH", `${repo.at}/git/refs/heads/podster/x`, { sha: c1, force: true }));
  rec("S2", "agent deletes podster/x via DELETE git/refs", await gh(A, "DELETE", `${repo.at}/git/refs/heads/podster/x`));
  push("S2", "agent deletes podster/x with git push :ref", A, ":refs/heads/podster/x");
  rec("S2", "agent creates podster/other via POST git/refs (accepted known limit)", await gh(A, "POST", `${repo.at}/git/refs`, { ref: "refs/heads/podster/other", sha: main0 }));

  // S2, the merge App bypasses podster-branches and podster-tasks.
  rec("S2", `merge App fast-forwards ${repo.branch} to c2 via PATCH git/refs`, await gh(M, "PATCH", `${repo.at}/git/refs/heads/${repo.branch}`, { sha: c2, force: false }));
  rec("S2", "merge App creates branch release-x via POST git/refs", await gh(M, "POST", `${repo.at}/git/refs`, { ref: "refs/heads/release-x", sha: c1 }));
  rec("S2", "merge App force-updates podster/x to c1 via PATCH git/refs", await gh(M, "PATCH", `${repo.at}/git/refs/heads/podster/x`, { sha: c1, force: true }));
  rec("S2", "merge App deletes podster/other via DELETE git/refs", await gh(M, "DELETE", `${repo.at}/git/refs/heads/podster/other`));
  push("S2", "merge App deletes release-x with git push :ref", M, ":refs/heads/release-x");

  // What is left, read with the merge token.
  const heads = await gh(M, "GET", `${repo.at}/git/matching-refs/heads/`);
  const tags = await gh(M, "GET", `${repo.at}/git/matching-refs/tags/`);
  const releases = await gh(M, "GET", `${repo.at}/releases`);
  const short = (sha) => (sha === c1 ? "c1" : sha === c2 ? "c2" : sha === main0 ? "initial" : "other");
  record("S2", "refs and releases at the end", {
    heads: Array.isArray(heads.json) ? heads.json.map((x) => `${x.ref}=${short(x.object.sha)}`) : heads.status,
    tags: Array.isArray(tags.json) ? tags.json.map((x) => x.ref) : tags.status,
    releases: Array.isArray(releases.json) ? releases.json.map((x) => ({ tag: x.tag_name, draft: x.draft })) : releases.status,
  });
  await readBack("provisioning App reads back the rulesets at the end");
}

// S3: does a default_branch_only fork carry the upstream's tags?
async function forkTags({ org, apps, P, makeRepo, base, rec, record }) {
  const up = await makeRepo("up");
  if (!up) return;
  const M = await apps.merge.token({ repositories: [up.name], permissions: { contents: "write", metadata: "read" } }, "scoped to the upstream");
  if (!M) return;
  const head = await gh(M, "GET", `${up.at}/git/ref/heads/${up.branch}`);
  const sha = head.json?.object?.sha;
  rec("S3", "merge App tags the upstream v0.1", await gh(M, "POST", `${up.at}/git/refs`, { ref: "refs/tags/v0.1", sha }));
  rec("S3", "merge App adds a second branch side to the upstream", await gh(M, "POST", `${up.at}/git/refs`, { ref: "refs/heads/side", sha }));

  // The same call apps/api/src/github/upstream.rs makes, with the token it asks for.
  const F = await apps.provision.token({ permissions: { administration: "write", contents: "read", metadata: "read" } }, "fork token, as ForkApp::Provisioning asks");
  if (!F) return;
  const forkName = `${base}-fork`;
  const fork = await gh(F, "POST", `/repositories/${up.id}/forks`, { organization: org, name: forkName, default_branch_only: true });
  rec("S3", "provisioning App forks the upstream into the same organization, default_branch_only", fork, {
    fork_name: fork.json?.name,
    fork_of_upstream: fork.json?.parent?.id === up.id || fork.json?.source?.id === up.id,
    accepted: fork.accepted ?? undefined,
  });
  if (fork.status !== 202) return;
  const at = `/repos/${org}/${fork.json.name}`;
  let tags, heads;
  for (let i = 0; i < 20; i++) {
    await sleep(3000);
    heads = await gh(F, "GET", `${at}/branches`);
    tags = await gh(F, "GET", `${at}/tags`);
    if (heads.status === 200 && Array.isArray(heads.json) && heads.json.length > 0) break;
  }
  record("S3", "the fork's branches and tags, read with the fork token", {
    branches_status: heads.status,
    branches: Array.isArray(heads.json) ? heads.json.map((x) => x.name) : null,
    tags_status: tags.status,
    tags: Array.isArray(tags.json) ? tags.json.map((x) => x.name) : null,
  });
}

// git with the token supplied only through GIT_ASKPASS, no credential helper (so nothing reaches the keychain), and
// no global or system config.
function gitRunner({ org, repo, work }) {
  const askpass = join(work, "askpass.sh");
  writeFileSync(askpass, '#!/bin/sh\nprintf "%s" "$F6_GIT_AUTH"\n');
  chmodSync(askpass, 0o700);
  const identity = { GIT_AUTHOR_NAME: "f6 spike", GIT_AUTHOR_EMAIL: "spike@invalid", GIT_COMMITTER_NAME: "f6 spike", GIT_COMMITTER_EMAIL: "spike@invalid" };
  const base = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", ...identity };
  const exec = (args, cwd, env) => {
    const p = spawnSync("git", ["-c", "credential.helper=", ...args], { cwd, env, encoding: "utf8" });
    const text = scrub(`${p.stdout ?? ""}\n${p.stderr ?? ""}`);
    const lines = text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("To ") && l !== "Done");
    return { exit: p.status, out: (p.stdout ?? "").trim(), lines };
  };
  return {
    url: `https://x-access-token@github.com/${org}/${repo}.git`,
    run: (token, args, cwd) => exec(args, cwd, { ...childEnv(base), GIT_ASKPASS: askpass, F6_GIT_AUTH: token }),
    local: (cwd, args) => exec(args, cwd, childEnv(base)),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(scrub(e?.message ?? e));
    process.exitCode = 1;
  });
}
