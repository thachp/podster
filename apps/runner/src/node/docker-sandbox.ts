/**
 * The task's container, on Docker (M7 step 9(b); the architect's rulings 1 and 4 on spike B; L1, L3 and M4 on #459).
 * Every task command runs here, through Runner's own tools, never in Claude Code.
 *
 * - **Hardened:** the image is pinned by its content digest (an image ID, `sha256:…`, run with `--pull never`); a numeric
 *   non-root UID (the owner's, so the task folder Runner made 0700 stays theirs); `--cap-drop ALL`;
 *   `no-new-privileges`; a read-only root; `/tmp` a bounded tmpfs; PID, memory, swap and CPU limits; a disk bound (a
 *   per-file size limit, a bounded tmpfs and a host-side size check of the task folder after every tool that writes);
 *   `--network none` unless the room lists hosts; no Docker socket, no device and no other mount than the task's folder;
 *   a fixed environment; and labels naming the run and this Runner's home, so a stop or a restart finds it.
 * - **Network:** none, unless the room's run policy lists hosts (the owner's approval of 2026-11-20). Then the container
 *   joins only the run's internal network, whose one other peer is the run's egress proxy (`egress-network.ts`,
 *   `egress-proxy.ts`), gets the proxy's address in its fixed environment, and a resolver that answers nothing outside
 *   that network: Docker 26 and later answer no outside name on an internal network, older Engines are refused
 *   (`docker_engine_too_old`), and its upstream resolver is an address that is never routed (`BLACKHOLE_DNS`). The
 *   internal network has no host address (`inhibit_ipv4`), so nothing on the machine is reachable from it. The proxy allows HTTPS `CONNECT`
 *   to port 443 of exactly the listed hosts, at public addresses only. Without a pinned proxy image, such a run is
 *   refused (`egress_proxy_unavailable`), never widened.
 * - **The disk bound for the whole run** (M2 on #460): the folder's size is checked on a timer, every
 *   `LIMITS.watch_ms`, independent of tool calls, so a process left running can't fill the disk between them, and a
 *   breach the timer finds halts the run too (re-review item 5); and after each shell call every process in the
 *   container but its init and its `sleep` is killed, so nothing a command left behind keeps running. A folder with
 *   too many entries counts as over the bound.
 * - **Why no `docker pause` around that kill:** Docker can't `exec` into a paused container, and from the host Runner
 *   can't signal the container's processes one by one (on a Mac they are inside Docker Desktop's VM). So each round
 *   lists `/proc` from inside, leaving out the listing's own process (`/proc/self`), init and the `sleep`, and kills
 *   what it found; it stops once two listings in a row find nothing. A command that keeps forking past
 *   `STRAY_LISTINGS` listings ends the container.
 * - **Toolchains** (the owner's ruling of 2026-11-20): a room that names toolchains runs in an image built FROM the
 *   base task image with them added, which `toolchainImage` gives (built and pinned on first need,
 *   `toolchain-images.ts`), with each toolchain's fixed environment, and the larger bounds in `TOOLCHAIN_LIMITS`, which a
 *   build needs. A room that names none runs in the base image with `LIMITS`, exactly as before. A toolchain image that
 *   can't be had refuses the run (`toolchain_image_unavailable`), never falls back to another image.
 * - **Its lifetime** is the run-time cap plus a margin: the container's `sleep` ends then, never runs forever (L2).
 * - **Tools from argument arrays, never a shell:** read is `cat -- ./path`; search is `rg` with fixed flags,
 *   `-e PATTERN -- ./path`; write is `mkdir -p -- ./dir` and `tee -- ./path` with the content on standard input; edit
 *   reads, replaces one exact match in Runner, and writes the same way. Only the `shell` tool, when the policy names it,
 *   runs `/bin/sh -c`, which is what that tool is.
 * - **Stop:** `kill` removes every container carrying the run's label (killing a `docker exec` client leaves its process
 *   running, so the container goes), then the run's egress proxy and network, after logging the proxy's decisions. At
 *   startup `reapAll` removes every container and egress network of this Runner's home, since one Runner holds the home
 *   at a time and anything left is a previous process's.
 *
 * The `docker` program is a seam (`DockerCli`), so tests run no Docker. It gets the allow-listed environment plus its
 * own settings: a throwaway `DOCKER_CONFIG`, and the daemon's address. Logs carry IDs and codes only.
 */
import type { EgressSeen } from "../core/observed.js";
import { DetailedError } from "../core/errors.js";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { toolchainEnv, type Toolchain } from "../core/toolchains.js";
import { checkContainerSpec, CONTAINER_ENV, CONTAINER_WORKDIR, EGRESS_ENV, MAX_TOOL_OUTPUT_BYTES, TASK_HOME, TASK_HOME_IN_FOLDER, TASK_NPM_CACHE, type ContainerSpec, type SandboxEvents, type TaskSandbox, type ToolOutput } from "../core/run-interface.js";
import type { ScratchCounts } from "../core/adapter.js";
import { silentLogger, type Logger } from "../core/runtime.js";
import { egressNames, egressSeenOf, logProxyDecisions, notListedHosts, openEgress, removeNetworks, ROLE_NETWORK, ROLE_PROXY, type EgressOpts } from "./egress-network.js";
import { onWindowsDrive } from "../core/policy.js";
import { onWindowsFilesystem } from "./platform.js";
import type { AllowedCall } from "../core/tool-policy.js";
import { childEnv } from "./child-env.js";
import { realpath } from "node:fs/promises";
import { ensureFolder, folderBytes } from "./safe-fs.js";

export type DockerResult = { code: number; stdout: string; stderr: string; cut: boolean };
/** Runs `docker` with these arguments. Never through a shell. */
export type DockerCli = (args: string[], opts: { input?: string; signal?: AbortSignal; timeoutMs: number; maxOutputBytes: number; env?: Record<string, string> }) => Promise<DockerResult>;

export const LABEL_RUN = "dev.podster.runner.run";
export const LABEL_HOME = "dev.podster.runner.home";
/**
 * Which container of a run a container is: `task` here, `claude`, `relay` and `network` in the driver's. The task
 * sandbox kills and confirms only its own (the eighth real run of #460: both it and the driver removed Claude Code's
 * containers by the run's label at once, and a removal racing another can fail and leave the container listed).
 */
export const LABEL_ROLE = "dev.podster.runner.role";
/** An image pinned by content: Docker's image ID, the digest of its configuration. */
export const IMAGE_ID = /^sha256:[0-9a-f]{64}$/;
const REF = /^[A-Za-z0-9_-]{1,128}$/;

/** **Proposed** figures. */
export const LIMITS = Object.freeze({
  pids: 256,
  memory: "2g",
  cpus: "2",
  tmpfs: "64m",
  file_bytes: 1024 * 1024 * 1024,
  folder_bytes: 4 * 1024 * 1024 * 1024,
  tool_ms: 120_000,
  docker_ms: 60_000,
  read_bytes: 1024 * 1024,
  watch_ms: 2_000,
  folder_entries: 200_000,
});
/**
 * **Proposed** figures for a room with any toolchain, only as far as builds need: more processes and threads (cargo runs
 * rustc jobs, each with codegen threads), memory for rustc and the linker, a larger /tmp for the linker's and
 * compilers' temporary files (it counts against memory), and ten minutes for one tool call, since a cold `cargo build`
 * or `uv sync` can take longer than two. Every other bound is `LIMITS`'.
 */
/** The most files `scratch` counts in one place: its output's cap, one byte a file. **Proposed** figure. */
export const MAX_SCRATCH_COUNT = 100_000;
export const TOOLCHAIN_LIMITS = Object.freeze({ ...LIMITS, pids: 1024, memory: "4g", tmpfs: "256m", tool_ms: 600_000 });
/** The bounds a container runs under. */
export type ContainerBounds = { readonly pids: number; readonly memory: string; readonly cpus: string; readonly tmpfs: string; readonly file_bytes: number; readonly tool_ms: number };
/** The bounds a spec's container runs under: `TOOLCHAIN_LIMITS` when it names any toolchain, else `LIMITS`. */
export function limitsFor(spec: Pick<ContainerSpec, "toolchains">): ContainerBounds {
  return spec.toolchains.length > 0 ? TOOLCHAIN_LIMITS : LIMITS;
}
/** A task folder where Runner can't make the task's HOME (`.cache/home`) as a plain folder of its own: refused. */
export const TASK_HOME_INVALID = "task_home_invalid";
/** A run whose room names toolchains, with no toolchain image to be had: refused, never run in another image. */
export const TOOLCHAIN_IMAGE_UNAVAILABLE = "toolchain_image_unavailable";
type Limits = { folder_bytes: number; folder_entries: number };
/**
 * A Docker failure as a fixed code with its step and exit code (`docker_rm_1`, `docker_ps_125`), never Docker's text
 * (the ninth real run of #460).
 */
export const dockerFailure = (step: string, code: number) => new Error(`docker_${step}_${Number.isSafeInteger(code) && code >= 0 ? code : "x"}`);

/** How many times, and how long apart, a removal is checked before it counts as lingering. **Proposed** figures. */
export const REMOVAL_CHECKS = 20;
/** The most runs whose refused hosts the sandbox keeps until the lifecycle takes them (issue 1046). */
export const REFUSALS_KEPT = 64;
export const REMOVAL_CHECK_MS = 250;
const realWait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Removes containers by ID, each named once, and confirms them gone. As Docker 28.5.1 behaves (probed 2026-11-18): a
 * container named twice in one `rm` (by its ID and its name) answers exit 1, "removal … is already in progress", for
 * the second, so nothing is ever named twice; `rm --force` of a container already gone answers exit 0 with "No such
 * container"; and an exit 1 whose every error is one of those two is followed by the check, never taken as done by
 * itself. Done means `listLeft` finds nothing, checked up to `REMOVAL_CHECKS` times.
 */
export async function removeContainers(docker: DockerCli, ids: readonly string[], listLeft: () => Promise<string[]>, wait: (ms: number) => Promise<void> = realWait): Promise<void> {
  const unique = [...new Set(ids)];
  if (unique.length > 0) {
    const r = await docker(["rm", "--force", ...unique], { timeoutMs: LIMITS.docker_ms, maxOutputBytes: 64 * 1024 });
    if (r.code !== 0) {
      const errors = r.stderr.split("\n").map((l) => l.trim()).filter((l) => l !== "");
      const benign = (l: string) => /No such container/i.test(l) || /removal of container \S+ is already in progress/i.test(l);
      if (r.code !== 1 || errors.length === 0 || !errors.every(benign)) throw dockerFailure("rm", r.code);
    }
  }
  for (let check = 0; check < REMOVAL_CHECKS; check++) {
    if ((await listLeft()).length === 0) return;
    await wait(REMOVAL_CHECK_MS);
  }
  throw new Error("docker_rm_lingers");
}

/** Runs `fn` every `ms` until the returned stop is called. */
export type Every = (ms: number, fn: () => Promise<void> | void) => () => void;
const realEvery: Every = (ms, fn) => {
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    void Promise.resolve()
      .then(fn)
      .catch(() => undefined)
      .finally(() => (busy = false));
  }, ms);
  timer.unref?.();
  return () => clearInterval(timer);
};

/** The `rg` flags, fixed: no config file, no links followed, bounded output. */
export const RG_FLAGS = ["--no-config", "--no-follow", "--no-heading", "--line-number", "--color", "never", "--max-count", "100", "--max-columns", "400", "--max-filesize", "1M"] as const;

const containerName = (ref: string) => `podster-run-${ref.toLowerCase()}`;
/** This home's label value: a hash, so no path reaches Docker's labels. */
export const homeLabel = (home: string) => createHash("sha256").update(home).digest("hex").slice(0, 32);

/** `docker run`'s arguments for a spec: the whole hardening list, and nothing from the task. */
export function runArgs(spec: ContainerSpec, opts: { image: string; uid: number; gid: number; home_label: string }): string[] {
  const allowlist = spec.network.kind === "allowlist";
  const limits = limitsFor(spec);
  const env = Object.entries({ ...CONTAINER_ENV, ...(allowlist ? EGRESS_ENV : {}), ...toolchainEnv(spec.toolchains) }).flatMap(([name, value]) => ["--env", `${name}=${value}`]);
  // Only the run's internal network, never a route out; its resolver answers only that network's names.
  const network = allowlist ? ["--network", egressNames(spec.run_ref).network, "--dns", BLACKHOLE_DNS] : ["--network", "none"];
  return [
    "run",
    "--detach",
    "--pull",
    "never",
    "--name",
    containerName(spec.run_ref),
    "--label",
    `${LABEL_RUN}=${spec.run_ref}`,
    "--label",
    `${LABEL_HOME}=${opts.home_label}`,
    "--label",
    `${LABEL_ROLE}=task`,
    "--user",
    `${opts.uid}:${opts.gid}`,
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--read-only",
    "--tmpfs",
    `/tmp:rw,nosuid,nodev,noexec,size=${limits.tmpfs}`,
    "--pids-limit",
    String(limits.pids),
    "--memory",
    limits.memory,
    "--memory-swap",
    limits.memory,
    "--cpus",
    limits.cpus,
    "--ulimit",
    `fsize=${limits.file_bytes}`,
    "--ulimit",
    "nofile=1024:1024",
    "--ulimit",
    "core=0",
    ...network,
    "--ipc",
    "none",
    ...env,
    "--mount",
    `type=bind,source=${spec.task_folder},target=${CONTAINER_WORKDIR}`,
    "--workdir",
    CONTAINER_WORKDIR,
    "--init",
    opts.image,
    "sleep",
    String(spec.max_seconds),
  ];
}

/** The program and arguments each tool runs as inside the container: never a shell, except the shell tool itself. */
export function toolArgv(call: AllowedCall): string[] | null {
  switch (call.tool) {
    case "read":
      return ["cat", "--", `./${call.path}`];
    case "search":
      return ["rg", ...RG_FLAGS, "-e", call.pattern, "--", `./${call.path}`];
    case "shell":
      return ["/bin/sh", "-c", call.command];
    default:
      return null;
  }
}

/** A run whose room lists hosts, on a Runner with no pinned egress proxy: refused, never widened to the internet. */
export const EGRESS_UNAVAILABLE = "egress_proxy_unavailable";
/** A run whose room lists hosts, on a Docker Engine older than `MIN_EGRESS_ENGINE`: refused. */
export const ENGINE_TOO_OLD = "docker_engine_too_old";
/**
 * The oldest Docker Engine an allowlist runs on: 26.0, whose resolver no longer forwards a container's lookups outside
 * an internal network. An older one could carry a task's DNS queries out, a channel past the proxy.
 */
export const MIN_EGRESS_ENGINE = 26;
/**
 * The task container's upstream resolver when its room lists hosts: an address of TEST-NET-1 (RFC 5737), which is never
 * routed, isn't loopback (Docker forwards to a loopback resolver from the host's own namespace), and is outside every
 * network the container is on. So even an engine that forwarded outside names would send them nowhere.
 */
export const BLACKHOLE_DNS = "192.0.2.1";

/** The Engine's major version from `docker version --format {{.Server.Version}}`, or null. */
export function engineMajor(stdout: string): number | null {
  const m = stdout.trim().match(/^(\d{1,4})\.\d{1,4}/);
  return m ? Number(m[1]) : null;
}

type Opened = { name: string; spec: ContainerSpec; sleep_pid: string | null; unwatch: () => void; events: SandboxEvents | null; opened_at_s: number };
/** The image for a set of toolchains (sorted, never empty), built and pinned on first need. */
export type ToolchainImages = (toolchains: readonly Toolchain[], signal: AbortSignal) => Promise<string>;

/** The most `/proc` listings one stray-reap may take before it ends the container instead. **Proposed** figure. */
export const STRAY_LISTINGS = 6;

/** The PIDs an `ls -l -- /proc` shows, leaving out the listing's own (the target of `/proc/self`). */
export function procListing(text: string): string[] {
  // Entries only: `ls -l` starts with a "total" line, which is no process.
  const lines = text.split("\n").map((l) => l.trim().split(/\s+/)).filter((f) => f.length >= 9);
  const self = new Set(lines.filter((f) => f.length >= 3 && f.at(-3) === "self" && f.at(-2) === "->").map((f) => f.at(-1) as string));
  return lines.map((f) => f.at(-1) ?? "").filter((name) => /^\d+$/.test(name) && !self.has(name));
}

export class DockerSandbox implements TaskSandbox {
  private readonly docker: DockerCli;
  private readonly image: string;
  private readonly uid: number;
  private readonly gid: number;
  private readonly homeLabel: string;
  private readonly workspaceRoot: (spec: ContainerSpec) => string;
  private readonly opened = new Map<string, Opened>();
  private readonly every: Every;
  private readonly limits: Limits;

  private readonly wait: (ms: number) => Promise<void>;
  private readonly mounts: () => string | null;
  private readonly egress: EgressOpts | null;
  private readonly toolchainImage: ToolchainImages | null;
  private engineChecked = false;
  private readonly refused = new Map<string, string[]>();
  /** Issue 980 (ruling 104): each run's egress decisions by host, for the work log's observed part, taken once. */
  private readonly seen = new Map<string, EgressSeen>();
  private readonly log: Logger;
  private readonly now: () => number;

  constructor(opts: {
    docker: DockerCli;
    image: string;
    uid: number;
    gid: number;
    home: string;
    workspaceRoot?: (spec: ContainerSpec) => string;
    every?: Every;
    limits?: Partial<Limits>;
    wait?: (ms: number) => Promise<void>;
    mounts?: () => string | null;
    /** The egress proxy's pinned image and Runner's built program for it; without them a room listing hosts can't run. */
    proxy?: { image: string; program: () => Promise<string> };
    /** The image for a room's toolchains; without it a room that names toolchains can't run. */
    toolchainImage?: ToolchainImages;
    log?: Logger;
    /** The host's clock in milliseconds, for when a run opened (`scratch`). */
    now?: () => number;
  }) {
    if (!IMAGE_ID.test(opts.image)) throw new Error("Runner's task image must be pinned by its sha256 image ID");
    if (opts.proxy && !IMAGE_ID.test(opts.proxy.image)) throw new Error("Runner's egress proxy image must be pinned by its sha256 image ID");
    if (!Number.isSafeInteger(opts.uid) || !Number.isSafeInteger(opts.gid) || opts.uid <= 0 || opts.gid < 0) throw new Error("Runner won't run a task container as root");
    this.docker = opts.docker;
    this.image = opts.image;
    this.uid = opts.uid;
    this.gid = opts.gid;
    this.homeLabel = homeLabel(opts.home);
    this.workspaceRoot = opts.workspaceRoot ?? ((spec) => dirname(dirname(spec.task_folder)));
    this.every = opts.every ?? realEvery;
    this.wait = opts.wait ?? realWait;
    // The system's mounts, read at each open; none (no check by type) where there's no /proc, as on a Mac.
    this.mounts = opts.mounts ?? (() => null);
    this.limits = { folder_bytes: opts.limits?.folder_bytes ?? LIMITS.folder_bytes, folder_entries: opts.limits?.folder_entries ?? LIMITS.folder_entries };
    this.log = opts.log ?? silentLogger;
    this.now = opts.now ?? Date.now;
    this.toolchainImage = opts.toolchainImage ?? null;
    this.egress = opts.proxy ? { docker: opts.docker, image: opts.proxy.image, program: opts.proxy.program, uid: opts.uid, gid: opts.gid, home_label: this.homeLabel, wait: this.wait } : null;
  }

  private async overBound(opened: Opened): Promise<boolean> {
    return (await folderBytes(opened.spec.task_folder, this.limits.folder_bytes, this.limits.folder_entries).catch(() => this.limits.folder_bytes + 1)) > this.limits.folder_bytes;
  }

  async open(spec: ContainerSpec, signal: AbortSignal, events?: SandboxEvents): Promise<void> {
    if (!REF.test(spec.run_ref)) throw new Error("run_ref_invalid");
    if (checkContainerSpec(spec) !== null) throw new Error("container_invalid");
    // Before the container starts, in whole seconds, so `scratch` counts everything the run writes in HOME.
    const openedAt = Math.floor(this.now() / 1000);
    // Never the Windows file system under WSL2, where modes aren't enforced (S-47); the run policy refuses it first.
    if (onWindowsDrive(spec.task_folder)) throw new Error("workspace_on_windows_drive");
    // No allowlist without an egress proxy to hold it: refused, never widened to the internet.
    if (spec.network.kind !== "none" && !this.egress) throw new Error(EGRESS_UNAVAILABLE);
    // Runner makes the task's folder itself, mode 0700, checking every segment for links (L3).
    await ensureFolder(this.workspaceRoot(spec), spec.task_folder, { makeRoot: true });
    // By its real path and its mount's type too (L1 on #471's review): a link, or a drive mounted somewhere other than
    // /mnt, can't put a task on the Windows file system.
    const real = await realpath(spec.task_folder);
    if (onWindowsDrive(real) || onWindowsFilesystem(real, this.mounts())) throw new Error("workspace_on_windows_drive");
    // The task's HOME, `.cache/home` in its folder (`TASK_HOME`), made by Runner as the task's user, every segment
    // checked for links, so no tool's dot folder lands in the work tree's commit. A repository whose `.cache` or
    // `.cache/home` is a link or a file refuses the run.
    try {
      await ensureFolder(spec.task_folder, join(spec.task_folder, ...TASK_HOME_IN_FOLDER));
    } catch {
      throw new Error(TASK_HOME_INVALID);
    }
    if (signal.aborted) throw new Error("halted");
    // The room's toolchain image, built and pinned on first need; any failure refuses the run, never another image.
    let image = this.image;
    if (spec.toolchains.length > 0) {
      if (!this.toolchainImage) throw new Error(TOOLCHAIN_IMAGE_UNAVAILABLE);
      let chosen: string;
      try {
        chosen = await this.toolchainImage(spec.toolchains, signal);
      } catch (error) {
        if (signal.aborted) throw new Error("halted");
        // Runner's own fixed message for the step that failed, for the diagnostics file, and for a failed build the tail
        // of Docker's error output after it (redacted there, never logged), so a person can see which fetch failed.
        const message = error instanceof Error ? error.message : "";
        if (error instanceof DetailedError && typeof error.detail.stderr === "string" && error.detail.stderr !== "")
          throw new DetailedError(TOOLCHAIN_IMAGE_UNAVAILABLE, { stderr: `${message}\n${error.detail.stderr}`, exit_code: error.detail.exit_code, cut: error.detail.cut });
        throw new DetailedError(TOOLCHAIN_IMAGE_UNAVAILABLE, { stderr: message });
      }
      if (!IMAGE_ID.test(chosen)) throw new Error(TOOLCHAIN_IMAGE_UNAVAILABLE);
      image = chosen;
      if (signal.aborted) throw new Error("halted");
    }
    if (spec.network.kind === "allowlist" && this.egress) {
      // Once per process: an Engine too old to keep DNS inside an internal network refuses every allowlist run.
      if (!this.engineChecked) {
        const v = await this.docker(["version", "--format", "{{.Server.Version}}"], { signal, timeoutMs: LIMITS.docker_ms, maxOutputBytes: 4096 });
        const major = v.code === 0 && !v.cut ? engineMajor(v.stdout) : null;
        if (major === null) throw dockerFailure("version", v.code);
        if (major < MIN_EGRESS_ENGINE) throw new Error(ENGINE_TOO_OLD);
        this.engineChecked = true;
      }
      // Recorded first, so a kill reaches a network or proxy a failed step still made.
      this.opened.set(spec.run_ref, { name: containerName(spec.run_ref), spec, sleep_pid: null, unwatch: () => undefined, events: events ?? null, opened_at_s: openedAt });
      try {
        await openEgress(this.egress, spec.run_ref, spec.network.hosts, spec.max_seconds, signal);
      } catch (error) {
        await this.kill(spec.run_ref).catch(() => undefined);
        throw error;
      }
    }
    const run = await this.docker(runArgs(spec, { image, uid: this.uid, gid: this.gid, home_label: this.homeLabel }), { signal, timeoutMs: LIMITS.docker_ms, maxOutputBytes: 4096 });
    // Recorded either way, so a kill reaches a container a failed or aborted `docker run` still made.
    const opened: Opened = { name: containerName(spec.run_ref), spec, sleep_pid: null, unwatch: () => undefined, events: events ?? null, opened_at_s: openedAt };
    this.opened.set(spec.run_ref, opened);
    if (run.code !== 0) throw new DetailedError("container_failed", { exit_code: run.code, stderr: run.stderr, cut: run.cut });
    // The disk bound, for the whole run, whatever runs in the container (M2).
    opened.unwatch = this.every(LIMITS.watch_ms, async () => {
      if (this.opened.get(spec.run_ref) === opened && (await this.overBound(opened))) await this.breach(opened);
    });
    // The container's own `sleep`, init's only child before any task command runs: kept by every reap after a shell call.
    const children = await this.docker(["exec", opened.name, "cat", "/proc/1/task/1/children"], { signal, timeoutMs: LIMITS.docker_ms, maxOutputBytes: 1024 });
    const pids = children.stdout.trim().split(/\s+/).filter((p) => p !== "");
    if (children.code !== 0 || pids.length !== 1 || !/^\d+$/.test(pids[0])) {
      await this.kill(spec.run_ref).catch(() => undefined);
      throw new DetailedError("container_failed", { exit_code: children.code, stderr: children.stderr, cut: children.cut });
    }
    opened.sleep_pid = pids[0];
  }

  /** A bound passed: the container goes, and the run is told, so it halts too. */
  private async breach(opened: Opened) {
    await this.kill(opened.spec.run_ref).catch(() => undefined);
    opened.events?.breach("disk_bound");
  }

  /**
   * Kills every process in the container but init (1) and its `sleep`, after a shell call (M2; re-review item 5). It
   * lists `/proc` and kills what it finds until two listings in a row find nothing; past `STRAY_LISTINGS` listings it
   * throws, and the caller ends the container.
   */
  private async reapStrays(opened: Opened, signal: AbortSignal): Promise<void> {
    const keep = new Set(["1", opened.sleep_pid ?? ""]);
    let empty = 0;
    for (let listing = 0; listing < STRAY_LISTINGS; listing++) {
      const r = await this.docker(["exec", opened.name, "ls", "-l", "--", "/proc"], { signal, timeoutMs: LIMITS.docker_ms, maxOutputBytes: 512 * 1024 });
      if (r.code !== 0) throw dockerFailure("exec_ls", r.code);
      if (r.cut) throw new Error("docker_exec_ls_cut");
      const strays = procListing(r.stdout).filter((p) => !keep.has(p));
      if (strays.length === 0) {
        if (++empty === 2) return;
        continue;
      }
      empty = 0;
      await this.docker(["exec", opened.name, "kill", "-KILL", "--", ...strays], { signal, timeoutMs: LIMITS.docker_ms, maxOutputBytes: 4096 });
    }
    throw new Error("strays_remain");
  }

  /**
   * How many files the run left where nothing is kept (2026-11-27): in its HOME since it opened, npm's pinned cache left
   * out, and in /tmp, a tmpfs of its own. Each is `find` printing one dot per file, so only a count comes back, never a
   * name; a count whose output was cut is the cut length. Null for a run this sandbox hasn't open.
   */
  async scratch(run_ref: string, signal: AbortSignal): Promise<ScratchCounts | null> {
    const opened = this.opened.get(run_ref);
    if (!opened) return null;
    const count = async (argv: string[]) => {
      const r = await this.docker(["exec", "--workdir", CONTAINER_WORKDIR, opened.name, ...argv], { signal, timeoutMs: LIMITS.docker_ms, maxOutputBytes: MAX_SCRATCH_COUNT });
      return r.stdout.length;
    };
    const home_files = await count(["find", TASK_HOME, "-xdev", "-path", TASK_NPM_CACHE, "-prune", "-o", "-type", "f", "-newermt", `@${opened.opened_at_s}`, "-printf", "."]);
    const tmp_files = await count(["find", "/tmp", "-xdev", "-type", "f", "-printf", "."]);
    return { home_files, tmp_files };
  }

  async exec(run_ref: string, call: AllowedCall, signal: AbortSignal): Promise<ToolOutput> {
    const opened = this.opened.get(run_ref);
    if (!opened) return { ok: false, text: "The task's container isn't open." };
    const output = await this.runTool(opened, call, signal);
    if (call.tool === "shell") {
      try {
        await this.reapStrays(opened, signal);
      } catch {
        await this.kill(run_ref);
        return { ok: false, text: "Runner stopped the task's container: what the command left running couldn't be ended." };
      }
    }
    if (call.tool === "write" || call.tool === "edit" || call.tool === "shell") {
      // The disk bound: a folder grown past it ends the container, so nothing more is written.
      if (await this.overBound(opened)) {
        await this.breach(opened);
        return { ok: false, text: "Runner stopped the task's container: its folder passed its size bound." };
      }
    }
    return output;
  }

  private async runTool(opened: Opened, call: AllowedCall, signal: AbortSignal): Promise<ToolOutput> {
    const inContainer = (argv: string[], input?: string, max = MAX_TOOL_OUTPUT_BYTES) =>
      this.docker(["exec", ...(input === undefined ? [] : ["--interactive"]), "--workdir", CONTAINER_WORKDIR, opened.name, ...argv], { input, signal, timeoutMs: limitsFor(opened.spec).tool_ms, maxOutputBytes: max });
    const text = (r: DockerResult) => (r.stdout + (r.stderr ? `\n${r.stderr}` : "")).trim() + (r.cut ? "\n[output cut]" : "");
    switch (call.tool) {
      case "read":
      case "shell": {
        const r = await inContainer(toolArgv(call) as string[]);
        return { ok: r.code === 0, text: text(r) };
      }
      case "search": {
        const r = await inContainer(toolArgv(call) as string[]);
        // rg answers 1 for no match, which isn't a failure.
        if (r.code === 1 && r.stdout === "") return { ok: true, text: "No matches." };
        return { ok: r.code === 0, text: text(r) };
      }
      case "write":
        return this.write(inContainer, call.path, call.content);
      case "edit": {
        const current = await inContainer(["cat", "--", `./${call.path}`], undefined, LIMITS.read_bytes);
        if (current.code !== 0 || current.cut) return { ok: false, text: "The file couldn't be read whole." };
        const at = current.stdout.indexOf(call.old);
        if (call.old === "" || at < 0 || current.stdout.indexOf(call.old, at + 1) >= 0) return { ok: false, text: "The text to replace must appear exactly once." };
        return this.write(inContainer, call.path, current.stdout.slice(0, at) + call.new + current.stdout.slice(at + call.old.length));
      }
      default:
        return { ok: false, text: "Runner refused this call." };
    }
  }

  private async write(inContainer: (argv: string[], input?: string, max?: number) => Promise<DockerResult>, path: string, content: string): Promise<ToolOutput> {
    const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : null;
    if (parent) {
      const made = await inContainer(["mkdir", "-p", "--", `./${parent}`]);
      if (made.code !== 0) return { ok: false, text: "The folder couldn't be made." };
    }
    // tee echoes what it writes; only its exit code is read.
    const r = await inContainer(["tee", "--", `./${path}`], content, 1024);
    return r.code === 0 ? { ok: true, text: "Written." } : { ok: false, text: "The file couldn't be written." };
  }

  /**
   * Removes the run's task container, by its run and role labels and by its name, whatever this process remembers. A
   * removal that fails is never taken as done: `rm` may answer 1 only because a name it was given is already gone.
   */
  async kill(run_ref: string): Promise<void> {
    if (!REF.test(run_ref)) throw new Error("run_ref_invalid");
    this.opened.get(run_ref)?.unwatch();
    // By labels and by name, resolved to IDs and each named once, then confirmed gone.
    const left = async () => [...new Set([...(await this.list([`label=${LABEL_RUN}=${run_ref}`, `label=${LABEL_ROLE}=task`])), ...(await this.list([`name=^/${containerName(run_ref)}$`]))])];
    // Each step is tried even if one before it threw, so a task container Docker won't remove never leaves the proxy
    // and networks behind; the first failure is thrown at the end, so the stop is never taken as done.
    const failures: unknown[] = [];
    const attempt = async (step: () => Promise<void>) => {
      try {
        await step();
      } catch (error) {
        failures.push(error);
      }
    };
    await attempt(async () => removeContainers(this.docker, await left(), left, this.wait));
    // Then the run's egress proxy, its decisions logged first, and its two networks.
    const proxies = async () => [...new Set([...(await this.list([`label=${LABEL_RUN}=${run_ref}`, `label=${LABEL_ROLE}=${ROLE_PROXY}`])), ...(await this.list([`name=^/${egressNames(run_ref).proxy}$`]))])];
    await attempt(async () => {
      const found = await proxies();
      if (found.length > 0) {
        const tally = await logProxyDecisions(this.docker, run_ref, this.log).catch(() => null);
        this.noteRefused(run_ref, notListedHosts(tally ?? []));
        // A proxy whose decisions couldn't be read leaves nothing, so no observed part claims the run reached nothing.
        if (tally) this.noteSeen(run_ref, egressSeenOf(tally));
      }
      await removeContainers(this.docker, found, proxies, this.wait);
    });
    await attempt(() => removeNetworks(this.docker, [`label=${LABEL_RUN}=${run_ref}`, `label=${LABEL_ROLE}=${ROLE_NETWORK}`], this.wait));
    if (failures.length > 0) throw failures[0];
  }

  /**
   * Issue 1046: the hosts the run's proxy refused as `host_not_listed`, read once its decisions are logged at the kill,
   * and handed over once: the lifecycle takes them for site requests after the run's stop is confirmed. At most
   * `REFUSALS_KEPT` runs are kept, the oldest dropped.
   */
  refusedHosts(run_ref: string): string[] {
    const hosts = this.refused.get(run_ref) ?? [];
    this.refused.delete(run_ref);
    return hosts;
  }

  /**
   * Issue 980 (ruling 104): what the run's proxy decided by host, read at the kill, handed over once for the work log's
   * observed part. Null when nothing was read. At most `REFUSALS_KEPT` runs are kept, the oldest dropped.
   */
  egressSeen(run_ref: string): EgressSeen | null {
    const seen = this.seen.get(run_ref) ?? null;
    this.seen.delete(run_ref);
    return seen;
  }

  private noteSeen(run_ref: string, seen: EgressSeen) {
    this.seen.set(run_ref, seen);
    while (this.seen.size > REFUSALS_KEPT) this.seen.delete(this.seen.keys().next().value as string);
  }

  private noteRefused(run_ref: string, hosts: string[]) {
    if (hosts.length === 0) return;
    this.refused.set(run_ref, [...new Set([...(this.refused.get(run_ref) ?? []), ...hosts])].sort());
    while (this.refused.size > REFUSALS_KEPT) this.refused.delete(this.refused.keys().next().value as string);
  }

  /** Nothing of the run's task container or egress is listed, by labels or by name (Docker names carry a leading slash). */
  async gone(run_ref: string): Promise<boolean> {
    if (!REF.test(run_ref)) throw new Error("run_ref_invalid");
    const left =
      (await this.list([`label=${LABEL_RUN}=${run_ref}`, `label=${LABEL_ROLE}=task`])).length === 0 &&
      (await this.list([`name=^/${containerName(run_ref)}$`])).length === 0 &&
      (await this.list([`label=${LABEL_RUN}=${run_ref}`, `label=${LABEL_ROLE}=${ROLE_PROXY}`])).length === 0 &&
      (await this.list([`name=^/${egressNames(run_ref).proxy}$`])).length === 0 &&
      (await this.listNetworks([`label=${LABEL_RUN}=${run_ref}`, `label=${LABEL_ROLE}=${ROLE_NETWORK}`])).length === 0;
    if (left) {
      this.opened.get(run_ref)?.unwatch();
      this.opened.delete(run_ref);
    }
    return left;
  }

  /** At startup, before any stop is confirmed (M4 on #459): every container of this home goes, then its egress networks. */
  async reapAll(): Promise<number> {
    const ids = await this.list([`label=${LABEL_HOME}=${this.homeLabel}`]);
    if (ids.length > 0) await removeContainers(this.docker, ids, () => this.list([`label=${LABEL_HOME}=${this.homeLabel}`]), this.wait);
    await removeNetworks(this.docker, [`label=${LABEL_HOME}=${this.homeLabel}`, `label=${LABEL_ROLE}=${ROLE_NETWORK}`], this.wait);
    return ids.length;
  }

  private async listNetworks(filters: string[]): Promise<string[]> {
    const r = await this.docker(["network", "ls", "--quiet", "--no-trunc", ...filters.flatMap((f) => ["--filter", f])], { timeoutMs: LIMITS.docker_ms, maxOutputBytes: 64 * 1024 });
    if (r.code !== 0) throw dockerFailure("network_ls", r.code);
    if (r.cut) throw new Error("docker_network_ls_cut");
    const ids = r.stdout.split("\n").map((l) => l.trim()).filter((l) => l !== "");
    if (!ids.every((id) => /^[A-Za-z0-9_.-]{1,128}$/.test(id))) throw new Error("docker_network_ls_output");
    return ids;
  }

  private async list(filters: string[]): Promise<string[]> {
    const r = await this.docker(["ps", "--all", "--quiet", "--no-trunc", ...filters.flatMap((f) => ["--filter", f])], { timeoutMs: LIMITS.docker_ms, maxOutputBytes: 64 * 1024 });
    if (r.code !== 0) throw dockerFailure("ps", r.code);
    if (r.cut) throw new Error("docker_ps_cut");
    const ids = r.stdout.split("\n").map((l) => l.trim()).filter((l) => l !== "");
    if (!ids.every((id) => /^[0-9a-f]{64}$/.test(id))) throw new Error("docker_ps_output");
    return ids;
  }
}

/** Where the `docker` program is, among fixed places; null if none. Nothing is run to find it. */
export function findDocker(exists: (path: string) => boolean = existsSync): string | null {
  for (const path of ["/usr/local/bin/docker", "/opt/homebrew/bin/docker", "/usr/bin/docker", "/Applications/Docker.app/Contents/Resources/bin/docker"]) if (exists(path)) return path;
  return null;
}

/** The daemon's address: `DOCKER_HOST` if set, else Docker Desktop's socket on a Mac when it exists, else Docker's default. */
export function dockerHost(env: NodeJS.ProcessEnv = process.env, platform = process.platform, exists: (path: string) => boolean = existsSync): string | undefined {
  if (env.DOCKER_HOST) return env.DOCKER_HOST;
  const desktop = join(env.HOME ?? homedir(), ".docker", "run", "docker.sock");
  return platform === "darwin" && exists(desktop) ? `unix://${desktop}` : undefined;
}

/** The real `docker`, from an argument array, with the allow-listed environment and bounded output. */
export function dockerCli(program: string, opts: { config_dir: string; host?: string }): DockerCli {
  const env = childEnv({ DOCKER_CONFIG: opts.config_dir, DOCKER_HOST: opts.host, DOCKER_CLI_HINTS: "false" });
  // `extra` carries values a `docker exec --env NAME` hands on by name, so none is ever an argument.
  return (args, { input, signal, timeoutMs, maxOutputBytes, env: extra }) =>
    new Promise((resolve, reject) => {
      // The handed-on values win, except Docker's own settings, which stay Runner's.
      const merged = extra ? { ...env, ...extra, ...Object.fromEntries(Object.entries(env).filter(([n]) => n.startsWith("DOCKER_"))) } : env;
      const child = spawn(program, args, { env: merged, stdio: ["pipe", "pipe", "pipe"], shell: false });
      let stdout = "";
      let stderr = "";
      let size = 0;
      let cut = false;
      const take = (into: "out" | "err") => (chunk: Buffer) => {
        if (size + chunk.length > maxOutputBytes) {
          cut = true;
          chunk = chunk.subarray(0, Math.max(0, maxOutputBytes - size));
        }
        size += chunk.length;
        if (into === "out") stdout += chunk.toString("utf8");
        else stderr += chunk.toString("utf8");
      };
      child.stdout.on("data", take("out"));
      child.stderr.on("data", take("err"));
      const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
      const onAbort = () => child.kill("SIGKILL");
      signal?.addEventListener("abort", onAbort, { once: true });
      child.on("error", (error) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        reject(new DetailedError("docker_unavailable", { errno: String((error as NodeJS.ErrnoException).code ?? "error") }));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        resolve({ code: code ?? -1, stdout, stderr, cut });
      });
      child.stdin.on("error", () => undefined);
      child.stdin.end(input ?? "");
    });
}
