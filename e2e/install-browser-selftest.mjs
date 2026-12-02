// Checks install-browser.mjs's decision with nothing real behind it: no download, no apt, no browser.
//
//   node install-browser-selftest.mjs
import { readFileSync } from "node:fs";
import { APT_SETTINGS, aptFailure, ATTEMPTS, backoffMs, depsAttempt, DOWNLOAD_SECONDS, FONT_PACKAGES, INSTALL_SECONDS, install, PINNED, WARNING_MARK } from "./install-browser.mjs";

let failed = 0;
const check = (passed, title) => {
  if (!passed) failed++;
  console.log(`${passed ? "ok  " : "FAIL"} ${title}`);
};

const ALL = { Arabic: true, Thai: true, Hebrew: true };
const starts = (glyphs = ALL, thai = "Liberation Serif") => ({ started: true, version: "chromium 1", glyphs, fonts: { Arabic: "DejaVu Sans", Thai: thai, Hebrew: "Liberation Serif" } });
const NO_THAI = starts({ Arabic: true, Thai: false, Hebrew: true });
const PINNED_THAI = starts(ALL, "Noto Sans Thai");
/** One run of `install`, with each step answering from a list in turn (its last answer repeats). */
async function run({ platform = "linux", download = [true], deps = [true], pin = [true], found = starts(), depsRetry = true }) {
  const calls = { download: 0, deps: 0, pin: 0, check: 0, slept: [], pinned: [] };
  // What the browser shows each time it's started: one answer every time, or a list in turn.
  const shows = Array.isArray(found) ? found : [found];
  const lines = [];
  const answer = (name, list) => async () => {
    const ok = list[Math.min(calls[name]++, list.length - 1)];
    return ok ? { ok: true } : { ok: false, why: `${name} said no`, ...(name === "deps" && !depsRetry ? { retry: false } : {}) };
  };
  const result = await install({
    platform,
    download: answer("download", download),
    deps: answer("deps", deps),
    pin: async (scripts) => (calls.pinned.push(scripts.join()), answer("pin", pin)()),
    check: async () => shows[Math.min(calls.check++, shows.length - 1)],
    sleep: async (ms) => void calls.slept.push(ms),
    say: (line) => lines.push(line),
  });
  return { ...result, calls, lines, text: lines.join("\n") };
}

{
  const r = await run({});
  check(r.code === 0 && r.path === "packages" && r.calls.deps === 1 && r.calls.slept.length === 0, "packages installed first time: done, no waiting");
  check(r.calls.check === 1, "the browser is started once even then");
  check(!r.text.includes(WARNING_MARK), "and there's no warning");
}
{
  const r = await run({ deps: [false, false, true] });
  check(r.code === 0 && r.path === "packages" && r.calls.deps === 3, "packages installed on the third attempt: done");
  check(r.calls.slept.join() === [backoffMs(1), backoffMs(2)].join() && backoffMs(2) > backoffMs(1) && backoffMs(ATTEMPTS) <= 30_000, "with a short, growing wait between attempts");
  check(!r.text.includes(WARNING_MARK), "and there's no warning");
}
{
  const r = await run({ deps: [false] });
  check(r.calls.deps === ATTEMPTS && ATTEMPTS === 3, "the packages are tried three times and no more");
  check(r.code === 0 && r.path === "fallback" && r.calls.pin === 0, "packages never installed, the browser starts and has every font: the run goes on, with no font installed");
  check(r.lines.filter((line) => line.startsWith(WARNING_MARK)).length === 1, "with the warning line, once, at the start of a line");
  check(r.text.includes("deps said no") && r.text.includes("runner image's own libraries and fonts"), "which says why and what the run is using");
}
{
  const r = await run({ deps: [false], depsRetry: false });
  check(r.calls.deps === 1 && r.calls.slept.length === 0 && r.text.includes("not tried again"), "a package failure another attempt can't fix is tried once, with no waiting");
  check(r.code === 0 && r.path === "fallback" && r.lines.filter((line) => line.startsWith(WARNING_MARK)).length === 1, "and goes on to the same fallback, with the warning");
  const stopped = await run({ deps: [false], depsRetry: false, found: starts(null) });
  check(stopped.code === 1 && !stopped.text.includes(WARNING_MARK), "where fonts that can't be told still stop the run");
}
{
  const r = await run({ deps: [false], found: { started: false, error: "error while loading shared libraries: libnss3.so" } });
  check(r.code === 1 && r.text.includes("libnss3.so") && !r.text.includes(WARNING_MARK), "packages never installed and the browser can't start: fails with the browser's error");
}
{
  const r = await run({ found: { started: false, error: "Executable doesn't exist" } });
  check(r.code === 1 && r.text.includes("Executable doesn't exist"), "a browser that can't start fails even when the packages installed");
}
{
  const r = await run({ deps: [false], found: [NO_THAI, PINNED_THAI] });
  check(r.code === 0 && r.path === "fallback" && r.calls.pinned.join("|") === "Thai" && r.calls.check === 2, "packages never installed and one script has no font: its pinned font is installed and the browser started again");
  const warning = r.lines.filter((line) => line.startsWith(WARNING_MARK));
  check(warning.length === 1 && warning[0].includes("Thai in Noto Sans Thai (pinned package)") && warning[0].includes("Arabic in DejaVu Sans (runner image)") && warning[0].includes("Hebrew in Liberation Serif (runner image)"), "and the warning says which font drew each script and where it came from");
  check(r.text.includes("Thai in Liberation Serif (NO GLYPH: drawn as a box)"), "after saying which script was drawn as a box before");
}
{
  const r = await run({ deps: [false], found: [NO_THAI, NO_THAI] });
  check(r.code === 1 && !r.text.includes(WARNING_MARK) && /still has no font for Thai\b/.test(r.text) && r.text.includes(FONT_PACKAGES), "a script still drawn as a box after its pinned font was installed: fails, naming it and the packages");
}
{
  const r = await run({ deps: [false], pin: [false], found: [NO_THAI, PINNED_THAI] });
  check(r.code === 1 && r.calls.check === 1 && !r.text.includes(WARNING_MARK) && r.text.includes("pin said no"), "a pinned font that can't be installed: fails with why");
}
{
  const r = await run({ deps: [false], found: starts({ Arabic: false, Thai: false, Hebrew: true }) });
  check(r.code === 1 && r.calls.pin === 0 && !r.text.includes(WARNING_MARK) && /no font for Arabic,/.test(r.text) && !PINNED.Arabic, "a script with no font and none pinned for it: fails, naming it, without installing anything");
}
{
  const r = await run({ deps: [false], found: [NO_THAI, { started: false, error: "it crashed" }] });
  check(r.code === 1 && r.text.includes("it crashed") && !r.text.includes(WARNING_MARK), "a browser that stops starting once the pinned font is in: fails with its error");
}
{
  const r = await run({ found: NO_THAI });
  check(r.code === 0 && r.path === "packages" && r.calls.pin === 0, "the pinned font is never installed when the packages were");
}
{
  const r = await run({ deps: [false], found: starts(null) });
  check(r.code === 1 && !r.text.includes(WARNING_MARK), "packages never installed and the fonts can't be told: fails");
}
{
  const r = await run({ found: starts({ Arabic: false, Thai: false, Hebrew: false }) });
  check(r.code === 0 && r.path === "packages", "the fonts are only asked about when the packages couldn't be installed");
}
{
  const r = await run({ download: [false] });
  check(r.code === 1 && r.calls.download === ATTEMPTS && r.calls.deps === 0 && r.calls.check === 0, "a browser that can't be downloaded fails after three attempts, before anything else");
  const later = await run({ download: [false, true] });
  check(later.code === 0 && later.calls.download === 2, "and one that downloads on the second attempt goes on");
}
{
  const r = await run({ platform: "darwin", deps: [false] });
  check(r.code === 0 && r.path === "no-packages" && r.calls.deps === 0 && r.calls.check === 1 && !r.text.includes(WARNING_MARK), "off Linux there are no packages to install, and the browser is still started");
}

// One attempt at the packages: the steps run as root, in order, and which failures are tried again.
const CONFIGS = { download: "/tmp/x/download.conf", install: "/tmp/x/install.conf" };
const INSTALL_DEPS = ["node", "cli.js", "install-deps", "chromium"];
/** depsAttempt with each root command answering from `answers` in turn (missing ones succeed). */
async function attempt(...answers) {
  const ran = [];
  const result = await depsAttempt({
    configs: CONFIGS,
    installDeps: INSTALL_DEPS,
    root: async (args, seconds) => (ran.push({ args, seconds }), answers[ran.length - 1] ?? { status: 0, output: "" }),
  });
  return { ...result, ran };
}
{
  const r = await attempt();
  check(r.ok && r.ran.length === 3, "a clean attempt runs three steps");
  check(r.ran[0].args.includes("dpkg") && r.ran[0].args.join(" ").endsWith("--configure -a") && r.ran[0].args.includes("DEBIAN_FRONTEND=noninteractive"), "first finishing anything dpkg left half done, without prompting");
  check(r.ran[1].args.join(" ") === `env APT_CONFIG=${CONFIGS.download} ${INSTALL_DEPS.join(" ")}` && r.ran[1].seconds === DOWNLOAD_SECONDS, "then install-deps downloading only, bounded by DOWNLOAD_SECONDS");
  check(r.ran[2].args.join(" ") === `env APT_CONFIG=${CONFIGS.install} ${INSTALL_DEPS.join(" ")}` && r.ran[2].seconds === INSTALL_SECONDS && INSTALL_SECONDS >= 5 * 60, "then install-deps installing, bounded only against a hang");
  check(DOWNLOAD_SECONDS >= 150 && DOWNLOAD_SECONDS * ATTEMPTS + INSTALL_SECONDS <= 30 * 60, "the download bound covers run 46965620707's 35 MB at 250 kB/s, and three download bounds plus one install bound stay under half an hour");
  check(APT_SETTINGS.some((line) => /^Acquire::Retries "\d+";$/.test(line)) && APT_SETTINGS.some((line) => /^Acquire::http::Timeout "\d+";$/.test(line)) && APT_SETTINGS.some((line) => /^DPkg::Lock::Timeout "\d+";$/.test(line)), "apt retries a request itself, gives up on a silent connection and waits for its lock");
}
{
  // Run 46965620707: the download was stopped by the timer, then dpkg had been interrupted.
  const slow = await attempt({ status: 0 }, { status: 124, output: "Get:8 http://azure.archive.ubuntu.com/ubuntu resolute/universe amd64v3 fonts-wqy-zenhei all 0.9.45-8build1 [7863 kB]" });
  check(!slow.ok && slow.retry === true && slow.ran.length === 2 && slow.why === `downloading the packages: no answer in ${DOWNLOAD_SECONDS} seconds`, "a download stopped by the timer is tried again, and nothing is installed in that attempt");
  const interrupted = await attempt({ status: 0 }, { status: 0 }, { status: 1, output: "Reading package lists...\nE: dpkg was interrupted, you must manually run 'sudo dpkg --configure -a' to correct the problem.\nFailed to install browser dependencies\nError: Installation process exited with code: 100" });
  check(!interrupted.ok && interrupted.retry === true && /dpkg was interrupted/.test(interrupted.why), "an install that finds dpkg interrupted is tried again (the next attempt starts with dpkg --configure -a)");
  const killed = await attempt({ status: 0 }, { status: 0 }, { status: 137, output: "Unpacking mesa-libgallium:amd64 ..." });
  check(!killed.ok && killed.retry === true, "an install stopped by its hang bound is tried again");
}
{
  const broken = await attempt({ status: 1, output: "dpkg: error processing package foo (--configure):\n installed foo package post-installation script subprocess returned error exit status 1" });
  check(!broken.ok && broken.retry === false && broken.ran.length === 1 && broken.why.startsWith("dpkg --configure -a:"), "a dpkg that can't finish what it has stops the attempts at once");
  const missing = await attempt({ status: 0 }, { status: 1, output: "Reading package lists...\nE: Unable to locate package libfoo1\nFailed to install browser dependencies" });
  check(!missing.ok && missing.retry === false && missing.why === "downloading the packages: exit 1: E: Unable to locate package libfoo1", "a package apt doesn't know isn't tried again, and says why");
  const locked = await attempt({ status: 2, output: "dpkg: error: dpkg frontend lock was locked by another process with pid 1234\nNote: removing the lock file is always wrong, and can end up damaging the\nlocked area and the entire system." });
  check(!locked.ok && locked.retry === true && locked.ran.length === 1 && /locked by another process/.test(locked.why), "a dpkg --configure -a that finds dpkg's lock held is tried again");
  check(aptFailure({ status: 2, output: "dpkg: error: dpkg status database is locked by another process" }, 1).transient, "and so is dpkg's older wording for it");
  const sudo = await attempt({ status: 1, output: "sudo: a password is required" });
  check(!sudo.ok && sudo.retry === false, "nor is a sudo that won't run without a password");
}
{
  const transient = [
    "Err:3 http://azure.archive.ubuntu.com/ubuntu resolute InRelease\n  Temporary failure resolving 'azure.archive.ubuntu.com'",
    "Err:5 http://azure.archive.ubuntu.com/ubuntu resolute/main amd64 fonts-unifont all 1:16.0.04-1build1\n  Could not connect to azure.archive.ubuntu.com:80 (10.0.0.1), connection timed out",
    "E: Failed to fetch http://azure.archive.ubuntu.com/ubuntu/pool/main/f/fonts/x.deb  Connection failed [IP: 10.0.0.1 80]",
    "E: Failed to fetch http://azure.archive.ubuntu.com/ubuntu/dists/resolute/InRelease  Hash Sum mismatch",
    "Err:2 http://azure.archive.ubuntu.com/ubuntu resolute InRelease\n  503  Service Unavailable [IP: 10.0.0.1 80]",
    "E: Could not get lock /var/lib/dpkg/lock-frontend. It is held by process 1234 (apt-get)",
    "E: Unable to fetch some archives, maybe run apt-get update or try with --fix-missing?",
  ];
  check(transient.every((output) => aptFailure({ status: 100, output }, 1).transient), "network, mirror and lock failures are tried again");
  const lasting = [
    "Get:5 http://azure.archive.ubuntu.com/ubuntu resolute/main amd64 libfoo [503 kB]\nE: Unable to locate package libfoo1",
    "E: Unmet dependencies. Try 'apt --fix-broken install' with no packages (or specify a solution).",
    "E: Sub-process /usr/bin/dpkg returned an error code (1)",
    "sudo: a password is required",
    "",
  ];
  check(lasting.every((output) => !aptFailure({ status: 100, output }, 1).transient), "anything else isn't, a 503 kB download size included");
  check(aptFailure({ status: 100, output: "E: Unmet dependencies. Try 'apt --fix-broken install'\nE: Sub-process /usr/bin/dpkg returned an error code (1)" }, 1).why === "exit 100: E: Sub-process /usr/bin/dpkg returned an error code (1)", "and its reason is apt's last error line");
}

// The letters asked about are the ones the accessibility run seeds. Read as text: importing either file would need Playwright.
const text = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
const letters = [...text("./browser-launch-check.mjs").match(/export const SCRIPTS = \{([^}]*)\}/)[1].matchAll(/"([^"]+)"/g)].map((found) => found[1]);
const seeded = text("./a11y.mjs").match(/const scripts = \[([^\]]*)\];/)?.[1] ?? "";
check(letters.length === 3 && letters.every((letter) => seeded.includes(`byBytes("${letter}`)), `the scripts asked about are the ones a11y.mjs seeds (${letters.join(" ")})`);
// And the other way: every letter a11y.mjs could put on a page, outside Latin, is in a script the launch check asks about.
// Escapes are read as the letters they stand for, so a script can't be seeded without being asked about.
{
  const names = [...text("./browser-launch-check.mjs").match(/export const SCRIPTS = \{([^}]*)\}/)[1].matchAll(/(\w+): "([^"]+)"/g)].map((found) => [found[1], found[2]]);
  check(names.every(([name, letter]) => new RegExp(`^\\p{Script=${name}}$`, "u").test(letter)), "each script the launch check asks about is named by its Unicode script, and its letter is in it");
  const unescaped = text("./a11y.mjs")
    .replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
  const covered = (letter) => names.some(([name]) => new RegExp(`\\p{Script=${name}}`, "u").test(letter));
  const uncovered = [...new Set([...unescaped].filter((ch) => /\p{L}/u.test(ch) && !/\p{Script=Latin}/u.test(ch) && !covered(ch)))];
  check(uncovered.length === 0, `a11y.mjs seeds no letter outside the scripts the launch check asks about${uncovered.length ? ` (it seeds ${uncovered.join(" ")})` : ""}`);
}
// The pinned fonts: an exact version with its hash in the lockfile, a development dependency only, and the file and its
// licence really in the package.
const manifest = JSON.parse(text("./package.json"));
const lock = JSON.parse(text("./package-lock.json"));
for (const [name, font] of Object.entries(PINNED)) {
  const locked = lock.packages[`node_modules/${font.package}`];
  check(/^\d+\.\d+\.\d+$/.test(manifest.devDependencies?.[font.package] ?? "") && !manifest.dependencies[font.package], `${name}'s font is a development dependency at an exact version`);
  check(locked?.version === manifest.devDependencies?.[font.package] && /^sha512-/.test(locked?.integrity ?? "") && locked.dev === true && !locked.hasInstallScript && !locked.dependencies, "the lockfile holds that version's hash, and the package runs nothing on install and brings nothing else");
  const inPackage = (file) => readFileSync(new URL(`./node_modules/${font.package}/${file}`, import.meta.url));
  let shipped = false;
  try {
    // A static TrueType file as shipped, which fontconfig reads, and the Open Font License beside it.
    shipped = inPackage(font.file).subarray(0, 4).equals(Buffer.from([0, 1, 0, 0])) && inPackage(font.licence).includes("SIL OPEN FONT LICENSE Version 1.1");
  } catch {}
  check(shipped, `the package has ${font.file} as TrueType and its Open Font License`);
}
// And CI installs the browser this way and no other.
const workflow = text("../.github/workflows/ci.yml");
check(/- run: node install-browser\.mjs\n\s+working-directory: e2e/.test(workflow), "ci.yml installs the browser with install-browser.mjs");
check(!/playwright install/.test(workflow.replace(/^\s*#.*$/gm, "")), "and nowhere with `playwright install`, which fails the job when apt's mirror is down");

console.log(failed ? `${failed} failed` : "install-browser selftest passed");
process.exit(failed ? 1 : 0);
