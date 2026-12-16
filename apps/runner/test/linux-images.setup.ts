// vitest.linux.config.ts's global setup: before any test file, pre-pull the pinned bases Runner's Dockerfiles build
// FROM, with a bounded retry (test/linux-images.ts says why and how). Only when a suite here will build them: the Linux
// proof on Linux with RUNNER_LINUX_DOCKER=1, or the egress or toolchain proof switched on by name.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dockerCli, dockerHost, findDocker } from "../src/node/docker-sandbox.js";
import { prePull, runnerBases } from "./linux-images.js";

export default async function setup(): Promise<void> {
  const builds = (process.platform === "linux" && process.env.RUNNER_LINUX_DOCKER === "1") || process.env.RUNNER_EGRESS_DOCKER === "1" || process.env.RUNNER_TOOLCHAIN_DOCKER === "1";
  const program = findDocker();
  if (!builds || program === null) return;
  // An empty Docker config, as the suites' own builds use: no credential helper, no stored login.
  const config = await mkdtemp(join(tmpdir(), "runner-prepull-"));
  try {
    const docker = dockerCli(program, { config_dir: config, host: dockerHost(process.env, process.platform) });
    const results = await prePull(await runnerBases(join(import.meta.dirname, "..")), docker, (ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    for (const r of results) console.log(`base image pre-pull: ${r.ref} ${r.outcome}${r.tries > 0 ? ` after ${r.tries} ${r.tries === 1 ? "try" : "tries"}` : ""}${r.reason ? `: ${r.reason}` : ""}`);
  } finally {
    await rm(config, { recursive: true, force: true });
  }
}
