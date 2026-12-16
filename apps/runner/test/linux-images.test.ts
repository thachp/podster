// The Linux suite's base-image pre-pull (test/linux-images.ts), with a fake `docker`: no Engine, no registry, no waiting.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { DockerCli, DockerResult } from "../src/node/docker-sandbox.js";
import { passing, pinnedBases, prePull, RUNNER_DOCKERFILES, runnerBases, TRIES, WAITS_MS } from "./linux-images.js";

const apps = join(import.meta.dirname, "..");
const DEBIAN = "debian:bookworm-slim@sha256:734a72b3d6142a71993b4bc580ca01d8ca687f77a2c422d96a961d3376b179bc";
const HUB_429 = 'Error response from daemon: failed to resolve reference "docker.io/library/debian@sha256:x": failed to authorize: failed to fetch oauth token: unexpected status from POST request to https://auth.docker.io/token: 429 Too Many Requests';

/** A fake `docker` answering `image inspect` and `pull` from scripted results, recording each call. */
function fake(inspect: DockerResult, pulls: DockerResult[]) {
  const calls: string[][] = [];
  const docker: DockerCli = async (args) => {
    calls.push(args);
    if (args[0] === "image") return inspect;
    const next = pulls.shift();
    if (!next) throw new Error("unexpected pull");
    return next;
  };
  return { docker, calls };
}
const ok = (stdout = ""): DockerResult => ({ code: 0, stdout, stderr: "", cut: false });
const no = (stderr: string): DockerResult => ({ code: 1, stdout: "", stderr, cut: false });

describe("the Linux suite's base-image pre-pull", () => {
  it("finds exactly the one pinned Debian every Runner Dockerfile builds FROM, never a `FROM ${BASE}`", async () => {
    const files = await RUNNER_DOCKERFILES(apps);
    expect(files.map((f) => f.slice(apps.length + 1)).sort()).toEqual(["claude-image/Dockerfile", "proxy-image/Dockerfile", "sandbox/Dockerfile", "toolchains/dotnet/Dockerfile", "toolchains/java/Dockerfile", "toolchains/python/Dockerfile", "toolchains/rust/Dockerfile"]);
    for (const f of files) expect(pinnedBases(await readFile(f, "utf8"))).toEqual([DEBIAN]);
    expect(await runnerBases(apps)).toEqual([DEBIAN]);
    expect(pinnedBases("FROM ${BASE}\nFROM debian:bookworm-slim AS x\nFROM node@sha256:abc\n")).toEqual([]);
  });

  it("pulls nothing when the Engine already has the reference", async () => {
    const { docker, calls } = fake(ok("sha256:1"), []);
    const waits: number[] = [];
    expect(await prePull([DEBIAN], docker, async (ms) => void waits.push(ms))).toEqual([{ ref: DEBIAN, outcome: "present", tries: 0 }]);
    expect(calls).toEqual([["image", "inspect", "--format", "{{.Id}}", DEBIAN]]);
    expect(waits).toEqual([]);
  });

  it("tries again after Docker Hub's 429, waiting 15 then 30 seconds, and pulls the same digest reference", async () => {
    const { docker, calls } = fake(no("No such image"), [no(HUB_429), no(HUB_429), ok()]);
    const waits: number[] = [];
    expect(await prePull([DEBIAN], docker, async (ms) => void waits.push(ms))).toEqual([{ ref: DEBIAN, outcome: "pulled", tries: 3 }]);
    expect(calls.slice(1)).toEqual([["pull", "--quiet", DEBIAN], ["pull", "--quiet", DEBIAN], ["pull", "--quiet", DEBIAN]]);
    expect(waits).toEqual([15_000, 30_000]);
  });

  it("stops after four tries and under two minutes of waiting, and reports the last refusal without throwing", async () => {
    const { docker, calls } = fake(no("No such image"), Array.from({ length: TRIES }, () => no(HUB_429)));
    const waits: number[] = [];
    expect(await prePull([DEBIAN], docker, async (ms) => void waits.push(ms))).toEqual([{ ref: DEBIAN, outcome: "failed", tries: 4, reason: HUB_429 }]);
    expect(calls.length).toBe(1 + TRIES);
    expect(waits).toEqual([...WAITS_MS]);
    expect(waits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(120_000);
  });

  it("doesn't try again after a refusal that can't pass", async () => {
    const { docker } = fake(no("No such image"), [no("Error response from daemon: manifest unknown")]);
    const waits: number[] = [];
    expect(await prePull([DEBIAN], docker, async (ms) => void waits.push(ms))).toEqual([{ ref: DEBIAN, outcome: "failed", tries: 1, reason: "Error response from daemon: manifest unknown" }]);
    expect(waits).toEqual([]);
  });

  it("counts rate limits, timeouts, dropped connections and 5xx as passing, and a missing manifest or a denial as not", () => {
    for (const t of [HUB_429, "toomanyrequests: You have reached your unauthenticated pull rate limit", "net/http: TLS handshake timeout", "read: connection reset by peer", "received unexpected HTTP status: 503 Service Unavailable", "unexpected EOF"]) expect([t, passing(t)]).toEqual([t, true]);
    for (const t of ["manifest unknown", "pull access denied for x, repository does not exist", "invalid reference format"]) expect([t, passing(t)]).toEqual([t, false]);
  });
});
