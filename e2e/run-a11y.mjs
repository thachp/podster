// Starts the gateway, the API and the dashboard's production build, then runs a11y.mjs against them.
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseJsonc } from "./jsonc.mjs";
import { setFileStatesWhileStopped } from "./asset-fixture.mjs";
import { startBounded } from "./bounded.mjs";
import { childEnv } from "./child-env.mjs";
import { isRequestLine, writeRequestLog } from "./request-log.mjs";
import { freePort, local, prepareStack, repo, run, startGateway, startWrangler } from "./stack.mjs";

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log(`Usage: node run-a11y.mjs [--skip-build] [--skip-web-build] [--browser=chromium|firefox|webkit]
       [--part=screens|keyboard]

Builds the API and the dashboard, starts the gateway, the API and the dashboard's production build locally, then
runs a11y.mjs against them. --skip-build reuses the last API build, and --skip-web-build the last dashboard build.
--part runs one part: screens is axe on each screen in both themes, and keyboard is the keyboard paths.
Without it, both run. CI runs each part in its own job.`);
  process.exit(0);
}

const here = dirname(fileURLToPath(import.meta.url));
const skipBuild = process.argv.includes("--skip-build");
// Checked before anything builds, and `--browser firefox` is refused rather than quietly running Chromium.
const browserArgs = process.argv.slice(2).filter((arg) => arg.startsWith("--browser"));
const browserName = browserArgs[0]?.slice("--browser=".length);
if (browserArgs.length > 1 || (browserArgs.length === 1 && !["chromium", "firefox", "webkit"].includes(browserName))) {
  console.error(`Choose one browser, as --browser=chromium, --browser=firefox or --browser=webkit, not: ${browserArgs.join(" ")}`);
  process.exit(2);
}
// Checked before anything builds too, and `--part screens` is refused rather than quietly running all of it.
const partArgs = process.argv.slice(2).filter((arg) => arg.startsWith("--part"));
const partName = partArgs[0]?.startsWith("--part=") ? partArgs[0].slice("--part=".length) : undefined;
if (partArgs.length > 1 || (partArgs.length === 1 && !["screens", "keyboard"].includes(partName))) {
  console.error(`Choose one part, as --part=screens or --part=keyboard, not: ${partArgs.join(" ")}`);
  process.exit(2);
}
const web = join(repo, "apps/web");

const { gateway, apiConfig, persist, privateKey, kid } = prepareStack({ skipBuild });
if (!skipBuild && !process.argv.includes("--skip-web-build")) run("npm", ["run", "build"], web);

const [gatewayPort, webPort] = [await freePort(), await freePort()];
const gatewayBase = `http://localhost:${gatewayPort}`;
// WebKit on macOS can't resolve a name under localhost, and the app's own port keeps it apart from the gateway.
const app = `http://${browserName === "webkit" ? "" : "app."}localhost:${webPort}`;
// One person walks every screen in seconds, well past a real person's limit of 120 reads a minute, so only this run's
// config raises the limits. Everything else about the gateway is its own.
const gatewayConfig = join(local, "gateway.wrangler.jsonc");
const { env: _env, ...gatewayBaseConfig } = parseJsonc(readFileSync(join(gateway, "wrangler.jsonc"), "utf8"));
writeFileSync(
  gatewayConfig,
  JSON.stringify({
    ...gatewayBaseConfig,
    main: join(gateway, "src/index.ts"),
    d1_databases: gatewayBaseConfig.d1_databases.map((db) => ({ ...db, migrations_dir: join(gateway, "migrations") })),
    ratelimits: gatewayBaseConfig.ratelimits.map((limit) => ({ ...limit, simple: { limit: 100_000, period: 60 } })),
  }),
);
// Workers in separate processes find each other through a registry, and another run's must not answer for these.
const registry = { WRANGLER_REGISTRY_PATH: join(local, "registry") };
// Made once, so the Workers come back with the same secrets, and everyone stays signed in, when the input asset fixture restarts them.
// REQUEST LOG. REQUEST_LOG "1" has the web Worker and the gateway print an ID-only line as each request starts and ends, and
// the log level "log" lets those and wrangler's own line for each answer through. Only this run sets it. A heavy keyboard
// path that fails asks for its window of these, written to results/traces/ when the run ends (request-log.mjs).
const backendVars = { AUTH_SECRET: randomBytes(32).toString("base64"), ASSERTION_SIGNING_JWK: JSON.stringify({ ...privateKey.export({ format: "jwk" }), kid }), BASE_URL: gatewayBase, APP_URL: app, ENABLE_PASSWORD_SIGNIN: "true", STRICT_PER_MINUTE: "100000", REQUEST_LOG: "1" };
const startBackend = async () => startGateway({ gateway, apiConfig, persist, gatewayConfig, port: gatewayPort, inspectorPort: await freePort(), env: registry, vars: backendVars, logLevel: "log" });
let backend = await startBackend();
// Every backend this run started, because the input asset fixture starts it again and a window can span the two.
const backends = [backend];
const dashboard = startWrangler({
  cwd: web,
  command: join(web, "node_modules/.bin/wrangler"),
  env: registry,
  args: ["--config", "dist/server/wrangler.json", "--port", String(webPort), "--inspector-port", String(await freePort()), "--var", `APP_URL:${app}`, "--var", `GATEWAY_URL:${gatewayBase}`, "--var", "REQUEST_LOG:1"],
  logLevel: "log",
});
// The windows a11y.mjs asked for, { label, from, to } each.
const requestLogWindows = [];
/** The end of a Worker's log for a failure, without the request lines, which would fill it. */
const endOfLog = (worker) =>
  worker.log
    .join("")
    .split("\n")
    .filter((line) => !isRequestLine(line))
    .join("\n")
    .slice(-3000);

async function waitForStack() {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (backend.stack.exitCode !== null || dashboard.stack.exitCode !== null) break;
    // The sign-in page reads through the binding, so it answers only once the dashboard reaches the gateway.
    const res = await fetch(`http://127.0.0.1:${webPort}/sign-in`, { headers: { host: new URL(app).host }, signal: AbortSignal.timeout(30_000) }).catch(() => null);
    const up = await fetch(`${gatewayBase}/.well-known/agent-configuration`, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (res?.status === 200 && up?.status === 200) return;
    await new Promise((done) => setTimeout(done, 500));
  }
  // Which one stopped, because their logs look alike.
  console.error(`--- the gateway and API (${backend.stack.exitCode === null ? "still running" : `exited ${backend.stack.exitCode}`}) ---\n${endOfLog(backend)}`);
  console.error(`--- the dashboard (${dashboard.stack.exitCode === null ? "still running" : `exited ${dashboard.stack.exitCode}`}) ---\n${endOfLog(dashboard)}`);
  throw new Error("the local stack didn't come up");
}

// The checks take about six minutes on CI when both parts run in one go, and under four for the longer part alone.
// a11y.mjs bounds each of its own waits and says which one stalled; this is the bound on all of it, for a stall it can't
// report itself, and it leaves the job's own limit time to show the logs.
const CHECKS_MS = 15 * 60_000;

let code = 1;
try {
  await waitForStack();
  console.log(`dashboard is up at ${app}\n`);
  // a11y.mjs starts a browser, so it gets the allow-listed environment and its own settings, not everything of ours:
  // where to look, which browser, where Playwright's browsers are if that was moved, and the commit for its results file.
  const passedOn = Object.fromEntries(["PLAYWRIGHT_BROWSERS_PATH", "GITHUB_SHA", "CI"].filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]]));
  const checks = startBounded({
    command: process.execPath,
    args: [join(here, "a11y.mjs")],
    options: { cwd: here, stdio: ["inherit", "inherit", "inherit", "ipc"], env: childEnv({ ...passedOn, ...(browserName ? { PODSTER_A11Y_BROWSER: browserName } : {}), ...(partName ? { PODSTER_A11Y_PART: partName } : {}), PODSTER_A11Y_APP: app, PODSTER_A11Y_GATEWAY: gatewayBase }) },
    ms: CHECKS_MS,
    // Its whole process group is stopped, and its browser's, so neither outlives this.
    onLate: () => console.error(`\nFAIL stalled: a11y.mjs hadn't finished ${CHECKS_MS / 60_000} minutes after it started. Its last line above is the last thing that finished.`),
  });
  {
    const { proc } = checks;
    // INPUT ASSET FIXTURE (screen 9a). Test-only: scan states can't arrive through a scanner here, so they're written with the
    // Workers stopped, then the Workers start again. Why, in asset-fixture.mjs.
    proc.on("message", (message) => {
      // Only numbers and the path's label are taken from the message, and the file's name is made here.
      if (message?.type === "request-log" && typeof message.label === "string" && Number.isFinite(message.from) && Number.isFinite(message.to)) {
        requestLogWindows.push({ label: message.label.slice(0, 200), from: message.from, to: message.to });
      }
    });
    proc.on("message", async (message) => {
      if (message?.type !== "set-file-states") return;
      try {
        // The runtime that holds the room's files isn't the process that answers on the port, and it can outlive both that
        // and wrangler's launcher. A room writes from an alarm a moment after its last command, so a runtime still running
        // then has the file locked. Only every process of the old stack having ended says the files are closed.
        // Writing under a live runtime could corrupt the room or be overwritten, so one that won't end stops the run.
        await setFileStatesWhileStopped(backend, persist, message.changes);
        backend = await startBackend();
        backends.push(backend);
        await waitForStack();
        proc.send({ type: "set-file-states:done" });
      } catch (error) {
        proc.send({ type: "set-file-states:done", error: String(error?.message ?? error) });
      }
    });
  }
  const ended = await checks.done;
  if (!ended.stopped) console.error("Some of a11y.mjs's processes were still running after being killed.");
  code = ended.code;
  // Written now, not when asked, so an answer that came after the path gave up is in it too.
  for (const window of requestLogWindows) {
    const file = join(here, "results", "traces", `request-log-${window.label.replace(/[^a-z0-9]+/gi, "-")}.txt`);
    try {
      const lines = writeRequestLog(file, window, [{ name: "dashboard", worker: dashboard }, ...backends.map((worker) => ({ name: "backend", worker }))]);
      console.error(`request log for "${window.label}": ${lines} lines kept at results/traces/${file.split("/").pop()}`);
    } catch (error) {
      console.error(`request log for "${window.label}": not kept: ${error.message}`);
    }
  }
  // Which is which, and whether each was still running, because their logs look alike.
  if (code !== 0) {
    for (const [name, worker] of [["the gateway and API", backend], ["the dashboard", dashboard]]) console.error(`\n--- end of the log of ${name} (${worker.stack.exitCode === null ? "still running" : `exited ${worker.stack.exitCode}`}) ---\n${endOfLog(worker)}`);
  }
} catch (error) {
  console.error(error);
} finally {
  backend.stop();
  dashboard.stop();
}
process.exit(code);
