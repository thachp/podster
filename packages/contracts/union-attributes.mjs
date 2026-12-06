// Which files git may merge by union. operations.lock is the only one: two PRs that each add an operation then don't
// conflict on it, and that's safe because check.mjs (operations-lock.mjs) requires the lock to equal openapi.yaml exactly.
// A union line anywhere else, in the root .gitattributes or any other, could bring back a capability, route or code that
// a PR deleted, so it's refused.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const ALLOWED_PATH = ".gitattributes";
export const ALLOWED_LINE = "packages/contracts/operations.lock merge=union";

// files: [{ path, text }] with path relative to the repository root.
export function unionProblems(files) {
  const problems = [];
  let allowed = 0;
  for (const { path, text } of files) {
    text.split("\n").forEach((raw, index) => {
      const line = raw.trim();
      if (!line || line.startsWith("#") || !/\bmerge=union\b/.test(line)) return;
      if (path === ALLOWED_PATH && line === ALLOWED_LINE) { allowed++; return; }
      problems.push(`${path} line ${index + 1}: \`${line}\` merges by union; only \`${ALLOWED_LINE}\` in the root ${ALLOWED_PATH} may`);
    });
  }
  if (allowed !== 1) problems.push(`${ALLOWED_PATH}: needs \`${ALLOWED_LINE}\` exactly once, found it ${allowed} times`);
  return problems;
}

// Every tracked .gitattributes in the repository, at any depth.
export function trackedAttributeFiles(root) {
  const paths = execFileSync("git", ["ls-files", "-z", "--", ".gitattributes", "*/.gitattributes"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  return paths.map((path) => ({ path, text: readFileSync(join(root, path), "utf8") }));
}
