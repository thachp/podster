// A native stack of each Chromium renderer, written when the accessibility run stalls. A stall there has been a page's main
// thread stuck inside Chromium's own code with no script of ours running (a programmatic scroll on oversight's heavy
// thread, twice in a week on Linux CI), and a performance trace shows only which call held it, not where inside it.
//
// Linux only: it reads /proc, and takes the stacks with elfutils' eu-stack. GitHub's Ubuntu image lets a process trace
// only its own descendants, and the renderer isn't eu-stack's, so eu-stack runs through `sudo -n` when it can't attach
// itself. Each renderer under this process is written, the busiest first, because nothing Chromium tells a client maps a
// page to its renderer's process ID; the stuck one is the one whose main thread is in Blink. Chrome for Testing ships
// stripped, so a frame may carry only an address: the file also has each module's build ID and mappings, and the browser's
// exact build, so the addresses can be symbolized later.
//
// Every step has a bound, nothing here throws, and what couldn't be done is written down instead. Programs started here
// get the allow-listed environment from child-env.mjs.
import { execFile } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { childEnv } from "./child-env.mjs";

/** eu-stack's time on one renderer, enforced as root by `timeout` too, so a stopped sudo can't leave it attached. */
const DUMP_SECONDS = 20;
/** The renderers written, busiest first. A run has a renderer for each open page and a spare or two. */
const MAX_RENDERERS = 6;
/** How long CPU use is sampled to order the renderers. */
const SAMPLE_MS = 500;
/** All of it. Past this, whatever has been gathered is written and the rest is skipped. */
export const NATIVE_STACK_MS = 75_000;

const read = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

/** A program's exit, output and failure, within `ms`. Never rejects. */
function run(command, args, ms) {
  return new Promise((done) => {
    try {
      execFile(command, args, { env: childEnv(), timeout: ms, killSignal: "SIGKILL", maxBuffer: 32 * 1024 * 1024, encoding: "utf8" }, (error, stdout, stderr) => {
        done({ ok: !error, stdout: stdout ?? "", stderr: stderr ?? "", why: error ? (error.code === "ENOENT" ? `${command} isn't installed` : error.killed ? `stopped after ${ms / 1000} seconds` : `exit ${error.code ?? error.signal}`) : null });
      });
    } catch (error) {
      done({ ok: false, stdout: "", stderr: "", why: String(error?.message ?? error) });
    }
  });
}

/** One process's parent, state and CPU ticks from /proc/<pid>/stat, or null. */
function stat(path) {
  const text = read(path);
  if (!text) return null;
  const close = text.lastIndexOf(")");
  const name = text.slice(text.indexOf("(") + 1, close);
  const fields = text.slice(close + 2).split(" ");
  return { name, state: fields[0], ppid: Number(fields[1]), ticks: Number(fields[11]) + Number(fields[12]) };
}

/** The renderers among this process's descendants, with their CPU ticks. */
export function renderersUnder(root = process.pid) {
  const all = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    const s = stat(`/proc/${pid}/stat`);
    if (s) all.push({ pid, ...s });
  }
  const under = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of all) {
      if (under.has(p.ppid) && !under.has(p.pid)) {
        under.add(p.pid);
        grew = true;
      }
    }
  }
  return all
    .filter((p) => p.pid !== root && under.has(p.pid))
    // Chromium rewrites its own command line into one space-separated string, so it's read as words either way.
    .map((p) => ({ ...p, args: (read(`/proc/${p.pid}/cmdline`) ?? "").split(/[\0 ]+/) }))
    .filter((p) => p.args.includes("--type=renderer"))
    .map(({ pid, ticks }) => ({ pid, ticks }));
}

/** Each thread's ID, name, state and kernel wait channel: enough to tell a running thread from a waiting one without eu-stack. */
function threads(pid) {
  let tids;
  try {
    tids = readdirSync(`/proc/${pid}/task`);
  } catch {
    return ["  (its threads couldn't be read)"];
  }
  return tids.map((tid) => {
    const s = stat(`/proc/${pid}/task/${tid}/stat`);
    const wchan = (read(`/proc/${pid}/task/${tid}/wchan`) ?? "?").trim() || "-";
    return `  ${tid} ${s?.name ?? "?"} state ${s?.state ?? "?"} wchan ${wchan}`;
  });
}

/** The executable mappings, for turning an address into a module offset. Paths and ranges only. */
function executableMaps(pid) {
  const text = read(`/proc/${pid}/maps`);
  if (!text) return ["  (its mappings couldn't be read)"];
  return text.split("\n").filter((line) => /^\S+ ..x. /.test(line) && line.includes("/")).map((line) => `  ${line.replace(/\s+/g, " ")}`);
}

/** eu-stack on `pid`: itself first, then as root through `sudo -n`, each within DUMP_SECONDS. */
async function stacks(pid) {
  const args = ["-p", String(pid), "-m", "-b", "-l"];
  const own = await run("eu-stack", args, (DUMP_SECONDS + 5) * 1000);
  if (own.ok || own.why === "eu-stack isn't installed") return { ...own, how: "eu-stack" };
  const asRoot = await run("sudo", ["-n", "timeout", "-s", "KILL", String(DUMP_SECONDS), "eu-stack", ...args], (DUMP_SECONDS + 5) * 1000);
  return { ...asRoot, how: "sudo -n eu-stack", before: `eu-stack on its own: ${own.why}; ${own.stderr.trim().split("\n")[0] ?? ""}` };
}

/**
 * Writes every renderer's native stacks to `file`, and returns a line for the log. Never rejects, and returns within
 * about NATIVE_STACK_MS: past that it writes what it has.
 */
export async function captureRendererStacks({ file, browser, ms = NATIVE_STACK_MS }) {
  const lines = [];
  const write = () => {
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${lines.join("\n")}\n`);
      return true;
    } catch {
      return false;
    }
  };
  let late = false;
  const work = (async () => {
    lines.push(`Native stacks of Chromium's renderers, ${new Date().toISOString()}, when the accessibility run stalled.`, `browser: ${browser}`);
    if (process.platform !== "linux") {
      lines.push(`Not taken: this is ${process.platform}, and the stacks are taken from /proc on Linux only.`);
      return "not on Linux";
    }
    const first = renderersUnder();
    await new Promise((done) => setTimeout(done, SAMPLE_MS).unref());
    const second = new Map(renderersUnder().map((r) => [r.pid, r.ticks]));
    const renderers = first.map((r) => ({ ...r, busy: (second.get(r.pid) ?? r.ticks) - r.ticks })).sort((a, b) => b.busy - a.busy || b.ticks - a.ticks);
    if (!renderers.length) {
      lines.push("No renderer was found under this process.");
      return "no renderer found";
    }
    // The build, once: every renderer runs the same executable.
    let exe = null;
    try {
      exe = readlinkSync(`/proc/${renderers[0].pid}/exe`);
    } catch {
      // Written as unknown below.
    }
    lines.push(`executable: ${exe ?? "unknown"}`);
    if (exe) {
      const described = await run("file", ["-L", exe], 10_000);
      lines.push(`file: ${described.ok ? described.stdout.trim() : `not described (${described.why})`}`);
    }
    lines.push(`renderers: ${renderers.map((r) => `${r.pid} (${r.busy} ticks in ${SAMPLE_MS} ms, ${r.ticks} in all)`).join(", ")}`);
    if (renderers.length > MAX_RENDERERS) lines.push(`Only the busiest ${MAX_RENDERERS} are written.`);
    let taken = 0;
    let why = null;
    for (const r of renderers.slice(0, MAX_RENDERERS)) {
      if (late) break;
      lines.push("", `=== renderer ${r.pid}, ${r.busy} ticks in ${SAMPLE_MS} ms ===`, "threads (id, name, state, wait channel):", ...threads(r.pid));
      const got = await stacks(r.pid);
      if (got.before) lines.push(got.before);
      if (got.ok) {
        taken += 1;
        lines.push(`--- ${got.how} ---`, got.stdout.trimEnd());
        if (got.stderr.trim()) lines.push(`--- ${got.how}'s warnings ---`, got.stderr.trimEnd().split("\n").slice(0, 40).join("\n"));
      } else {
        why = got.why;
        lines.push(`--- no stacks (${got.how}): ${got.why} ---`, got.stderr.trimEnd().split("\n").slice(0, 10).join("\n"));
      }
      lines.push("--- executable mappings ---", ...executableMaps(r.pid));
    }
    return `${taken} of ${Math.min(renderers.length, MAX_RENDERERS)} renderers' stacks taken${why ? ` (not taken: ${why})` : ""}`;
  })().catch((error) => {
    lines.push(`Stopped: ${String(error?.message ?? error).split("\n")[0]}`);
    return "stopped by an error";
  });
  const outcome = await Promise.race([work, new Promise((done) => setTimeout(() => done(null), ms).unref())]);
  if (outcome === null) {
    late = true;
    lines.push(`Stopped after ${ms / 1000} seconds; the rest wasn't taken.`);
  }
  return `native stacks: ${outcome ?? `stopped after ${ms / 1000} seconds`}; ${write() ? `written to ${file}` : "the file couldn't be written"}`;
}
