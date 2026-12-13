// Runs the contracts' checks: check.mjs, then every *.test.mjs in this folder by name, one at a time, each in its own
// node process. A new test file runs without being added to package.json. Stops at the first that fails, with its exit
// code, as the `&&` chain it replaces did; exit 1 if no test file is found, so a broken glob can't pass.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const tests = readdirSync(here).filter((name) => name.endsWith(".test.mjs")).sort();
if (tests.length === 0) {
  console.error(`run-tests: no *.test.mjs in ${here}`);
  process.exit(1);
}
for (const file of ["check.mjs", ...tests]) {
  const run = spawnSync(process.execPath, [join(here, file)], { cwd: here, stdio: "inherit" });
  if (run.status !== 0) {
    console.error(`run-tests: ${file} failed (${run.signal ?? `exit ${run.status}`})`);
    process.exit(run.status || 1);
  }
}
console.log(`run-tests: check.mjs and ${tests.length} test files passed`);
