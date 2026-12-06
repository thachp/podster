// Checks the client build that `npm run build` just wrote (security review L3 of PR 1055): the Mermaid frame script and parse
// worker are there, and dist/client/_headers serves them with their own CSP and nosniff, beside vinext's immutable cache rule.
// A later build that drops the rule fails here, before anything deploys. e2e/a11y.mjs checks the same headers as served.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const client = fileURLToPath(new URL("../dist/client/", import.meta.url));
const failures = [];
const check = (condition, message) => condition || failures.push(message);

const frames = existsSync(`${client}_next/static/frames`) ? readdirSync(`${client}_next/static/frames`) : [];
check(frames.some((name) => /^mermaid-frame-[0-9a-f]{16}\.js$/.test(name)), "no mermaid-frame-<hash>.js in dist/client/_next/static/frames");
check(frames.some((name) => /^mermaid-parse-[0-9a-f]{16}\.js$/.test(name)), "no mermaid-parse-<hash>.js in dist/client/_next/static/frames");

const headers = existsSync(`${client}_headers`) ? readFileSync(`${client}_headers`, "utf8") : "";
/** Each rule's path and its header lines, as Workers static assets read the file. */
const rules = [];
for (const line of headers.split("\n")) {
  if (!line.trim() || line.trim().startsWith("#")) continue;
  if (/^\s/.test(line)) rules.at(-1)?.headers.push(line.trim());
  else rules.push({ path: line.trim(), headers: [] });
}
const rule = (path) => rules.find((one) => one.path === path)?.headers ?? [];
check(rule("/_next/static/frames/*").includes("Content-Security-Policy: default-src 'none'"), "_headers doesn't give /_next/static/frames/* Content-Security-Policy: default-src 'none'");
check(rule("/_next/static/frames/*").includes("X-Content-Type-Options: nosniff"), "_headers doesn't give /_next/static/frames/* X-Content-Type-Options: nosniff");
check(rule("/_next/static/*").includes("Cache-Control: public, max-age=31536000, immutable"), "_headers lost vinext's immutable cache rule for /_next/static/*");
check(!rule("/_next/static/frames/*").some((line) => line.startsWith("Cache-Control:")), "the frames rule repeats Cache-Control, which would be joined to vinext's");

if (failures.length) {
  for (const failure of failures) console.error(`FAIL ${failure}`);
  process.exit(1);
}
console.log("build-output: the Mermaid scripts and their headers are in place");
