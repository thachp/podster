// CI's cache of the toolchain downloads (scripts/toolchain-files.mjs): the pins it reads from the toolchain Dockerfiles,
// so what CI caches and serves to Runner's real-Docker test is exactly what each Dockerfile fetches and checks. Nothing
// is downloaded here.
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { TOOLCHAINS } from "../src/core/toolchains.js";
import { ARCHES, FETCH_ARGS, TOOLCHAIN_ARCH, TOOLCHAIN_SOURCES } from "../src/node/toolchain-images.js";
import { cacheKey, pinned } from "../scripts/toolchain-files.mjs";

const TOOLCHAINS_DIR = fileURLToPath(new URL("../toolchains/", import.meta.url));
const temps: string[] = [];
afterEach(async () => {
  for (const dir of temps.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("the toolchain files CI caches", () => {
  it.each([["amd64"], ["arm64"]])("on %s: one per address ARG, at that architecture's address, with the sum its Dockerfile checks", async (dockerArch) => {
    const pins = await pinned(dockerArch);
    expect(pins.map((p) => p.arg).sort()).toEqual(Object.keys(FETCH_ARGS).sort());
    for (const p of pins) {
      expect(FETCH_ARGS[p.arg]).toBe(p.toolchain);
      expect(p.url).toMatch(/^https:\/\/[^\s$]+$/);
      const arch = TOOLCHAIN_ARCH[p.toolchain][ARCHES[dockerArch]];
      if (p.arg !== "MAVEN_URL") expect(p.url).toContain(arch);
      // A name the loopback address may carry, distinct for each file.
      expect(p.name).toMatch(/^[a-z]+-[a-z-]+\.tar\.gz$/);
      expect(p.sum).toMatch(p.algorithm === "sha512" ? /^[0-9a-f]{128}$/ : /^[0-9a-f]{64}$/);
      const text = await readFile(join(TOOLCHAIN_SOURCES[p.toolchain], "Dockerfile"), "utf8");
      expect(text).toContain(`${p.sum} ${p.file}`);
      expect(text).toContain(`ADD \${${p.arg}} /fetch/${p.file}`);
      expect(text).toContain(`${p.algorithm}sum -c`);
    }
    expect(new Set(pins.map((p) => p.name)).size).toBe(pins.length);
    expect(new Set(pins.map((p) => p.toolchain))).toEqual(new Set(TOOLCHAINS));
  });

  it("takes the sum for the architecture asked for, never the other one's", async () => {
    const amd = await pinned("amd64");
    const arm = await pinned("arm64");
    for (const p of amd) {
      const other = arm.find((q) => q.arg === p.arg);
      if (p.arg === "MAVEN_URL") expect(other?.sum).toBe(p.sum);
      else expect(other?.sum).not.toBe(p.sum);
    }
    expect(amd.find((p) => p.arg === "JDK_URL")?.sum).toBe("760f91b22c3efc9bd1b64ff950598231be82928cc807e30691a0e7a2995a62c0");
    expect(arm.find((p) => p.arg === "JDK_URL")?.sum).toBe("c37879e0d08eeb1baa69fcbb7758cd455b7b1c0ceab1e2a136ccb1713c530984");
  });

  it("keys the cache by architecture and every pin", async () => {
    const amd = await cacheKey("amd64");
    expect(amd).toMatch(/^toolchains-amd64-[0-9a-f]{64}$/);
    expect(await cacheKey("amd64")).toBe(amd);
    expect(await cacheKey("arm64")).not.toBe(amd);
    await expect(pinned("riscv64")).rejects.toThrow(/architecture/);
  });

  it("refuses a Dockerfile with a remote ADD that isn't an address ARG, or a download with no pinned sum", async () => {
    const copy = async () => {
      const dir = await mkdtemp(join(tmpdir(), "runner-tcf-"));
      temps.push(dir);
      await cp(TOOLCHAINS_DIR, dir, { recursive: true });
      return dir;
    };
    const literal = await copy();
    const java = join(literal, "java", "Dockerfile");
    await writeFile(java, (await readFile(java, "utf8")).replace("ADD ${JDK_URL} /fetch/jdk.tar.gz", "ADD https://example.com/jdk.tar.gz /fetch/jdk.tar.gz"));
    await expect(pinned("amd64", literal)).rejects.toThrow(/isn't one of its address ARGs/);
    const unsummed = await copy();
    const python = join(unsummed, "python", "Dockerfile");
    await writeFile(python, (await readFile(python, "utf8")).replace(/[0-9a-f]{64} uv\.tar\.gz/g, "uv.tar.gz"));
    await expect(pinned("amd64", unsummed)).rejects.toThrow(/no single pinned sum for uv\.tar\.gz/);
  });
});
