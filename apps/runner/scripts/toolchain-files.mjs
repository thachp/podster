#!/usr/bin/env node
// CI's copy of every toolchain download, for Runner's real-Docker test (test/toolchains-docker.test.ts with
// RUNNER_TOOLCHAIN_FILES). A Dockerfile's remote ADD is fetched again on every build, and the download sites refuse
// hosted CI's shared egress at times: Maven Central answered 429 (CI run 45600622961) and GitHub's release downloads 403
// (CI run 46897455248, the Temurin JDK fetched a second time in one job). So CI's `runner` job keeps the files in
// actions/cache, keyed by their pinned addresses and sums, fetches them only on a miss, and the test serves them to the
// builds on 127.0.0.1 through each Dockerfile's address ARG. Runner itself never does this: it always builds from the
// Dockerfiles' own addresses.
//
//   node scripts/toolchain-files.mjs key           prints `key=toolchains-<arch>-<SHA-256 of the pins>`, for $GITHUB_OUTPUT
//   node scripts/toolchain-files.mjs fetch <dir>   makes sure <dir> holds every file, each hashing to its pin
//
// The addresses and sums are read from the toolchain Dockerfiles (each `ARG <NAME>_URL=` default, the `ADD ${<NAME>_URL}`
// that names its file, and the sum written for that file, for this machine's architecture), so they can't drift from
// what Runner builds. A file already in <dir> is used only if it hashes to its pin; otherwise it is fetched again. A
// fetch is tried at most three times, waiting what a 429 or 503's Retry-After asks (at most two minutes) or 30 s, and
// the result is kept only if it hashes to the pin. Nothing else is written.
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

const TOOLCHAINS_DIR = fileURLToPath(new URL("../toolchains/", import.meta.url));
const TOOLCHAINS = ["dotnet", "java", "python", "rust"];
const MAX_BYTES = 1024 * 1024 * 1024;
const TRIES = 3;
const MAX_WAIT_MS = 120_000;
const DEFAULT_WAIT_MS = 30_000;
/** Docker's name for this machine's architecture, as the Dockerfiles' `case` lines spell it. */
const DOCKER_ARCH = { x64: "amd64", arm64: "arm64" }[process.arch] ?? "";

const usage = "usage: node scripts/toolchain-files.mjs key | fetch <dir>";

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Every download the toolchain Dockerfiles make, for `dockerArch` (`amd64` or `arm64`): the toolchain, its address
 * ARG, the address with ARCH filled in, the file the ADD writes, the name CI keeps it under, and its pinned sum.
 */
export async function pinned(dockerArch = DOCKER_ARCH, dir = TOOLCHAINS_DIR) {
  if (dockerArch !== "amd64" && dockerArch !== "arm64") throw new Error(`no toolchain files for architecture ${dockerArch || process.arch}`);
  const all = [];
  for (const toolchain of TOOLCHAINS) {
    const path = join(dir, toolchain, "Dockerfile");
    const text = (await readFile(path, "utf8"))
      .split("\n")
      .filter((line) => !line.startsWith("#"))
      .join("\n");
    const fetchStage = text.slice(text.indexOf(" AS fetch\n"), text.indexOf("\nFROM ${BASE}"));
    // ARCH as this toolchain spells it, from the fetch stage's `case "$ARCH/$(dpkg --print-architecture)"` branch.
    const arch = new RegExp(`^ +([a-z0-9_]+)/${dockerArch}\\) `, "m").exec(fetchStage)?.[1];
    if (!arch) throw new Error(`${path} has no ${dockerArch} branch in its fetch stage`);
    const branch = fetchStage.slice(fetchStage.indexOf(`${arch}/${dockerArch}) `));
    const ownBranch = branch.slice(0, branch.indexOf(";;"));
    const adds = [...fetchStage.matchAll(/^ADD \$\{([A-Z_]+_URL)\} \/fetch\/([a-z-]+\.tar\.gz)$/gm)];
    if (adds.length === 0 || /^ADD (?!\$\{[A-Z_]+_URL\} )/m.test(text)) throw new Error(`${path} has an ADD that isn't one of its address ARGs`);
    for (const [, arg, file] of adds) {
      const address = new RegExp(`^ARG ${arg}=(https://\\S+)$`, "m").exec(fetchStage)?.[1];
      if (!address) throw new Error(`${path} has no https default for ${arg}`);
      const url = address.replaceAll("${ARCH}", arch);
      if (url.includes("$")) throw new Error(`${path}'s ${arg} names a variable other than ARCH`);
      // The sum written for this file: in this architecture's branch if it has one there, else the one line naming it.
      const line = new RegExp(`(?:^| )([0-9a-f]{128}|[0-9a-f]{64}) ${escape(file)}(?: |$)`, "m");
      let sum = line.exec(ownBranch)?.[1];
      if (!sum) {
        const everywhere = [...fetchStage.matchAll(new RegExp(line.source, "gm"))];
        if (everywhere.length === 1) sum = everywhere[0][1];
      }
      if (!sum) throw new Error(`${path} has no single pinned sum for ${file} on ${dockerArch}`);
      all.push({ toolchain, arg, url, file, name: `${toolchain}-${file}`, algorithm: sum.length === 128 ? "sha512" : "sha256", sum });
    }
  }
  return all;
}

/** The cache key: every pin's address and sum, for this architecture. */
export async function cacheKey(dockerArch = DOCKER_ARCH) {
  const pins = await pinned(dockerArch);
  const text = pins.map((p) => `${p.arg} ${p.url} ${p.algorithm} ${p.sum}\n`).join("");
  return `toolchains-${dockerArch}-${createHash("sha256").update(text).digest("hex")}`;
}

/** A file's hash, streamed; null when there's no file. */
async function hashFile(path, algorithm) {
  const hash = createHash(algorithm);
  try {
    await pipeline(createReadStream(path), hash);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
  return hash.digest("hex");
}

/** Seconds or an HTTP date, as Retry-After gives it, bounded. */
function waitFor(response) {
  const after = response.headers.get("retry-after");
  if (after === null) return DEFAULT_WAIT_MS;
  const ms = /^\d+$/.test(after.trim()) ? Number(after.trim()) * 1000 : Date.parse(after) - Date.now();
  return Number.isFinite(ms) ? Math.min(Math.max(ms, 1000), MAX_WAIT_MS) : DEFAULT_WAIT_MS;
}

/** Streams `url` to `part`, returning its hash; throws on a refusal it won't try again or a body over the bound. */
async function downloadTo(url, part, algorithm) {
  for (let i = 1; ; i++) {
    let response;
    try {
      response = await fetch(url, { redirect: "follow", headers: { "user-agent": "podster-ci-toolchain-cache" } });
    } catch (error) {
      if (i >= TRIES) throw error;
      console.log(`toolchain files - no answer on try ${i}, waiting ${DEFAULT_WAIT_MS / 1000} s`);
      await sleep(DEFAULT_WAIT_MS);
      continue;
    }
    if (response.ok && response.body) {
      if (!response.url.startsWith("https://")) throw new Error("the download was redirected off https");
      const hash = createHash(algorithm);
      let bytes = 0;
      const count = new Transform({
        transform(chunk, _encoding, done) {
          bytes += chunk.byteLength;
          if (bytes > MAX_BYTES) return done(new Error("the download is larger than expected"));
          hash.update(chunk);
          done(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(response.body), count, createWriteStream(part, { mode: 0o644 }));
      return hash.digest("hex");
    }
    await response.body?.cancel();
    // GitHub's release downloads answer 403 for a while, as Maven Central answers 429; both are tried again.
    const again = (response.status === 403 || response.status === 429 || response.status >= 500) && i < TRIES;
    if (!again) throw new Error(`the download answered ${response.status} on try ${i}`);
    const ms = response.status === 429 || response.status === 503 ? waitFor(response) : DEFAULT_WAIT_MS;
    console.log(`toolchain files - ${response.status} on try ${i}, waiting ${Math.round(ms / 1000)} s`);
    await sleep(ms);
  }
}

async function fetchInto(dir) {
  await mkdir(dir, { recursive: true });
  for (const pin of await pinned()) {
    const path = join(dir, pin.name);
    if ((await hashFile(path, pin.algorithm)) === pin.sum) {
      console.log(`toolchain files - ${pin.name} cached, ${pin.algorithm} matches the pin`);
      continue;
    }
    const part = `${path}.part`;
    try {
      const sum = await downloadTo(pin.url, part, pin.algorithm);
      if (sum !== pin.sum) throw new Error(`${pin.name} doesn't hash to its pinned ${pin.algorithm}`);
      await rename(part, path);
    } finally {
      await rm(part, { force: true });
    }
    console.log(`toolchain files - ${pin.name} fetched from ${new URL(pin.url).host}, ${pin.algorithm} matches the pin`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, dir] = process.argv.slice(2);
  try {
    if (command === "key" && dir === undefined) console.log(`key=${await cacheKey()}`);
    else if (command === "fetch" && dir) await fetchInto(dir);
    else {
      console.log(usage);
      process.exit(command === "--help" ? 0 : 2);
    }
  } catch (error) {
    console.error(`toolchain files - ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
