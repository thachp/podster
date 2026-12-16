// The Linux suite's (vitest.linux.config.ts) pre-pull of the base images Runner's own Dockerfiles build FROM, so a
// transient refusal from Docker Hub doesn't fail the suite. CI's `runner` job failed twice in two days when Docker Hub
// answered an anonymous token request with 429 Too Many Requests (the latest, run 49902569106).
//
// Runner's Dockerfiles (sandbox, claude-image, proxy-image, toolchains/*) are the product and keep their `FROM
// debian:bookworm-slim@sha256:…` lines as they are: this only pulls those exact references, by digest, before the
// builds. `docker build` without `--pull` then resolves them from the Engine's own store, so the builds are identical
// and reach Docker Hub for nothing. It pulls from Docker Hub itself, not a mirror: a mirror's copy would carry the
// mirror's name, and a tag can't give it the `debian@sha256:…` reference the builds resolve, so they would go to Docker
// Hub anyway. Test-only images pull from Google's Docker Hub mirror instead (old-git.test.ts).
//
// Bounded: at most 4 tries, waiting 15, 30 and 60 seconds between them, so under two minutes of waiting in all, and
// only after a refusal that can pass (a rate limit, a timeout, a dropped connection, a registry's 5xx). Anything else,
// or the last refusal, is reported and left for the builds to meet themselves, with their own message.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { DockerCli } from "../src/node/docker-sandbox.js";

/** The Dockerfiles Runner builds, under `apps` (apps/runner). */
export const RUNNER_DOCKERFILES = async (apps: string): Promise<string[]> => [
  join(apps, "sandbox", "Dockerfile"),
  join(apps, "claude-image", "Dockerfile"),
  join(apps, "proxy-image", "Dockerfile"),
  ...(await readdir(join(apps, "toolchains"), { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => join(apps, "toolchains", d.name, "Dockerfile")).sort(),
];

/** Every `FROM <name>[:tag]@sha256:<64 hex>` a Dockerfile names, once each, in order. A `FROM ${BASE}` isn't one. */
export function pinnedBases(dockerfile: string): string[] {
  const out: string[] = [];
  for (const m of dockerfile.matchAll(/^FROM\s+([a-z0-9][a-z0-9._/-]*(?::[A-Za-z0-9._-]+)?@sha256:[0-9a-f]{64})(?:\s|$)/gm)) if (!out.includes(m[1] as string)) out.push(m[1] as string);
  return out;
}

export const TRIES = 4;
/** The waits before tries 2, 3 and 4. */
export const WAITS_MS = [15_000, 30_000, 60_000] as const;

/** A refusal worth another try: Docker Hub's rate limit, a timeout, a dropped connection or a registry's 5xx. */
export const passing = (text: string): boolean =>
  /\b429\b|too ?many ?requests|toomanyrequests|rate.?limit|timeout|timed out|i\/o timeout|connection reset|connection refused|unexpected EOF|TLS handshake|\b50[0234]\b|service unavailable|bad gateway/i.test(text);

export type PullOutcome = { ref: string; outcome: "present" | "pulled" | "failed"; tries: number; reason?: string };

/** Pulls each reference unless the Engine already has it, with the bounded retry above. Never throws. */
export async function prePull(refs: string[], docker: DockerCli, wait: (ms: number) => Promise<void>): Promise<PullOutcome[]> {
  const results: PullOutcome[] = [];
  for (const ref of refs) {
    const have = await docker(["image", "inspect", "--format", "{{.Id}}", ref], { timeoutMs: 60_000, maxOutputBytes: 4096 });
    if (have.code === 0) {
      results.push({ ref, outcome: "present", tries: 0 });
      continue;
    }
    let done: PullOutcome | null = null;
    for (let tryNo = 1; tryNo <= TRIES && done === null; tryNo++) {
      const pulled = await docker(["pull", "--quiet", ref], { timeoutMs: 5 * 60_000, maxOutputBytes: 64 * 1024 });
      if (pulled.code === 0) done = { ref, outcome: "pulled", tries: tryNo };
      else if (tryNo === TRIES || !passing(pulled.stderr + pulled.stdout)) done = { ref, outcome: "failed", tries: tryNo, reason: (pulled.stderr || pulled.stdout).trim().split("\n").slice(-1)[0] ?? "" };
      else await wait(WAITS_MS[tryNo - 1] as number);
    }
    results.push(done as PullOutcome);
  }
  return results;
}

/** The pinned bases of every Dockerfile Runner builds, once each. */
export async function runnerBases(apps: string): Promise<string[]> {
  const all: string[] = [];
  for (const file of await RUNNER_DOCKERFILES(apps)) for (const ref of pinnedBases(await readFile(file, "utf8"))) if (!all.includes(ref)) all.push(ref);
  return all;
}
