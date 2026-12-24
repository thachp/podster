// A static check that every npm override in the repository names one exact version.
//
//   node override-pin-check.mjs [--self-test]
//
// An override with a range (`^8.1.12`, `~8.3.8`, `>=1`, `1.x`, `*`, `latest`) lets `npm ci` resolve past the version
// the lockfile holds once a newer release is out, and `npm ci` then refuses the lockfile. On 2026-12-23 tar 8.2.0 did
// that to apps/runner's `"tar": "^8.1.12"`, and every PR's runner job failed until PR 1355 pinned it. So each override,
// at any depth of nesting (`"satori": { "fflate": "0.7.5" }`, a `"."` key included), must be a plain version: three
// numbers, with an optional prerelease and build tag. A `$name` reference, an `npm:` alias, a URL, a path or a tag is
// refused too: each can float or point outside the registry's version for that name.
//
// It reads every tracked package.json (`git ls-files`), so node_modules and other worktrees are never read. It doesn't
// check that the pinned version is the one the lockfile resolves; `npm ci` refuses a mismatch on its own.
//
// Exit 1 if anything is found.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

// Every override in one parsed package.json that isn't an exact version, as { path, value }.
export function floatingOverrides(pkg) {
  const found = [];
  const walk = (node, path) => {
    for (const [name, value] of Object.entries(node)) {
      const here = [...path, name];
      if (value !== null && typeof value === "object" && !Array.isArray(value)) walk(value, here);
      else if (typeof value !== "string" || !EXACT.test(value)) found.push({ path: here.join(" > "), value });
    }
  };
  const overrides = pkg?.overrides;
  if (overrides === undefined) return found;
  if (overrides === null || typeof overrides !== "object" || Array.isArray(overrides)) {
    return [{ path: "(overrides)", value: overrides }];
  }
  walk(overrides, []);
  return found;
}

function selfTest() {
  let failed = 0;
  const check = (label, pkg, expected) => {
    const got = floatingOverrides(pkg).map((f) => f.path);
    const ok = JSON.stringify(got) === JSON.stringify(expected);
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${label}${ok ? "" : `: expected ${JSON.stringify(expected)}, got ${JSON.stringify(got)}`}`);
  };
  check("no overrides", { name: "x" }, []);
  check("empty overrides", { overrides: {} }, []);
  check("exact versions pass", { overrides: { ws: "8.23.1", vite: "8.3.8", tar: "8.1.12" } }, []);
  check("prerelease and build pass", { overrides: { a: "1.0.0-rc.1", b: "2.3.4+build.7", c: "1.2.3-beta.2+sha.5" } }, []);
  check("nested exact passes", { overrides: { satori: { fflate: "0.7.5" } } }, []);
  check("nested dot key exact passes", { overrides: { foo: { ".": "1.0.0", bar: "2.0.0" } } }, []);
  check("caret", { overrides: { tar: "^8.1.12" } }, ["tar"]);
  check("tilde", { overrides: { vite: "~8.3.8" } }, ["vite"]);
  check("latest", { overrides: { a: "latest" } }, ["a"]);
  check("star and x ranges", { overrides: { a: "*", b: "1.x", c: "1.2.x", d: "1", e: "1.2" } }, ["a", "b", "c", "d", "e"]);
  check("comparators and unions", { overrides: { a: ">=1.0.0", b: "<2.0.0", c: "1.0.0 - 2.0.0", d: "1.0.0 || 2.0.0", e: "=1.0.0" } }, [
    "a",
    "b",
    "c",
    "d",
    "e",
  ]);
  check("v prefix and spaces", { overrides: { a: "v1.0.0", b: " 1.0.0", c: "1.0.0 " } }, ["a", "b", "c"]);
  check("references, aliases, urls, paths, tags", {
    overrides: { a: "$a", b: "npm:other@1.0.0", c: "https://example.com/c.tgz", d: "file:../d", e: "github:x/y", f: "next" },
  }, ["a", "b", "c", "d", "e", "f"]);
  check("empty and non-string values", { overrides: { a: "", b: 1, c: null, d: true, e: ["1.0.0"] } }, ["a", "b", "c", "d", "e"]);
  check("nested floating", { overrides: { satori: { fflate: "^0.7.5" }, foo: { ".": "~1.0.0" } } }, ["satori > fflate", "foo > ."]);
  check("mixed reports only floating", { overrides: { ws: "^8.23.0", vite: "8.3.8" } }, ["ws"]);
  check("overrides not an object", { overrides: "1.0.0" }, ["(overrides)"]);
  check("overrides an array", { overrides: ["ws"] }, ["(overrides)"]);
  console.log(failed ? `\n${failed} failed` : "\noverride-pin-check self-test: all passed");
  return failed ? 1 : 0;
}

function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const files = execFileSync("git", ["ls-files", "-z", "--", "package.json", "*/package.json"], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter(Boolean)
    .sort();
  if (!files.length) {
    console.error("override-pin-check: git listed no package.json; run it inside the repository.");
    return 1;
  }
  const problems = [];
  let withOverrides = 0;
  for (const file of files) {
    const pkg = JSON.parse(readFileSync(join(root, file), "utf8"));
    if (pkg.overrides !== undefined) withOverrides++;
    for (const { path, value } of floatingOverrides(pkg)) problems.push(`${file}: override ${path} is ${JSON.stringify(value)}`);
  }
  for (const problem of problems) console.error(problem);
  if (problems.length) {
    console.error(
      `\noverride-pin-check: ${problems.length} override(s) aren't one exact version. Pin each to the version its own package-lock.json resolves.`,
    );
    return 1;
  }
  console.log(`override-pin-check: passed (${files.length} package.json files, ${withOverrides} with overrides)`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(process.argv.includes("--self-test") ? selfTest() : main());
}
