// The names of the settings the API reads as plain configuration, found in its own source, and the rule that none of
// them is a secret on a deployed Worker. scripts/deploy-staging refuses on that rule before it changes anything.
//
// Why (the deep review of PR #450, 2026-11-18): the API reads switches such as `RELEASES`, `HOSTNAME_RESOLVER_URL`,
// `PUBLIC_SUFFIX_RULES`, `PUBLIC_ROOMS` and `MANAGED_REPOSITORIES` through `env.var` and `crate::setting`, which read
// any string binding. A Worker secret of one of those names would switch a feature on, survive every deploy, and never
// be seen by the checks that read apps/api/wrangler.jsonc. That refusal stays.
//
// The release provider's credentials and IDs are the other way round (audit item E3, 2026-11-23): the API reads them
// with `crate::secret`, so they are secrets by design, which the owner sets with `wrangler secret put` and which survive
// deploys. They are left out of the names, and `release` reports which of them staging holds (RELEASE_SECRETS, below).
//
// The names aren't listed by hand. A setting's name is either the value of a `const NAME: &str = "NAME";` in a file
// under apps/api/src that reads settings (calls `setting(env, …)`, `crate::setting(env, …)` or `env.var(`), which is how the release path's modules name
// their settings and the form the API's own tests read them by, or a string literal read directly, as
// `env.var("NAME")` or `setting(env, "NAME")`. A name the source also reads with `env.secret(` or `crate::secret(`, by a
// literal or a const, is a secret by design and is left out, and so is a name in FAILPOINTS_ONLY, below. Today that gives the release path's settings and PUBLIC_ROOMS,
// MANAGED_REPOSITORIES and REPOSITORY_REQUESTERS, which staging sets in wrangler.jsonc and are the same kind of switch.
//
//   node scripts/setting-names.mjs names apps/api/src
//     prints the names, one per line, sorted. Exit 1 if the folder can't be read or gives none, or RELEASES isn't one.
//   node scripts/setting-names.mjs check apps/api/src < secret-list.json
//     reads `wrangler secret list --format json` on stdin. Exit 0 and prints nothing when no secret has one of the
//     names; exit 1 and prints why when one does, or when the list can't be read. Secret names are printed, never values,
//     and `secret list` gives no values.
//   node scripts/setting-names.mjs release apps/api/src < secret-list.json
//     reads the same list and prints which of RELEASE_SECRETS it holds and which it doesn't, by name. Exit 0 whatever
//     is missing, since staging runs without release; exit 1 when the list can't be read, or a name in RELEASE_SECRETS
//     is one the source reads as plain configuration, so the list can't drift into a switch.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const CONST = /const\s+([A-Z][A-Z0-9_]*)\s*:\s*&(?:'static\s+)?str\s*=\s*"([A-Z][A-Z0-9_]*)"\s*;/g;
// A file reads settings when it calls the API's own reader, `setting(env, …)` or `crate::setting(&self.env, …)`, with
// the env as its first argument, or `env.var(`. Not any function named `setting`: `crate::previews::setting(env)` and
// `crate::releases::setting(env)` are wrappers taking only the env, `fn setting(` is a definition, and the word in a
// comment is prose, so none of them makes a file's consts settings.
const READS_SETTING = /(?<![\w.:])(?:crate\s*::\s*)?setting\s*\(\s*&?[a-z_][a-z0-9_.]*\s*,|\benv\s*\.\s*var\s*\(/;
// Read directly by a string literal: `env.var("NAME")`, `setting(env, "NAME")` or `crate::setting(env, "NAME")`.
const LITERAL_READ = /(?:\benv\s*\.\s*var|\bsetting)\s*\(\s*(?:[a-z_][a-z0-9_]*\s*,\s*)?"([A-Z][A-Z0-9_]*)"\s*\)/g;
// Names read only in test builds, under `#[cfg(feature = "failpoints")]`, which staging never builds, so a secret of
// that name changes nothing there. Kept by hand, since telling a `cfg` block's reach from text isn't reliable; a name
// here that the source no longer reads is reported, so the list can't go stale.
export const FAILPOINTS_ONLY = [
  "TEST_STORE_RECONCILE_ACCOUNT", // app_stores.rs, StoreProvider::for_reconcile
];
const SECRET_LITERAL = /\benv\s*\.\s*secret\s*\(\s*"([A-Z][A-Z0-9_]*)"\s*\)/g;
const SECRET_BY_NAME = /\benv\s*\.\s*secret\s*\(\s*([A-Z][A-Z0-9_]*)\s*\)/g;
// `secret(env, "NAME")`, `crate::secret(&self.env, NAME)` and the like: the API's own secret reader, in apps/api/src/lib.rs.
const CRATE_SECRET_LITERAL = /(?<![.\w])(?:crate\s*::\s*)?secret\s*\(\s*&?[a-z_][a-z0-9_.]*\s*,\s*"([A-Z][A-Z0-9_]*)"\s*\)/g;
const CRATE_SECRET_BY_NAME = /(?<![.\w])(?:crate\s*::\s*)?secret\s*\(\s*&?[a-z_][a-z0-9_.]*\s*,\s*([A-Z][A-Z0-9_]*)\s*\)/g;

// The release provider's settings and the release App's (docs/staging.md, "Setting up release (M6)"), each a Worker
// secret the owner sets on the API Worker. RELEASES isn't one: it is a switch, set separately, and never a secret.
export const RELEASE_SECRETS = [
  "CONTENT_ACCOUNT_ID",
  "CONTENT_DISPATCH_NAMESPACE",
  "CONTENT_KV_NAMESPACE_ID",
  "CONTENT_DOMAIN",
  "CONTENT_SCRIPTS_TOKEN",
  "CONTENT_ROUTING_TOKEN",
  "CONTENT_STORE_TOKEN",
  "CUSTOM_HOSTNAME_ZONE_ID",
  "CUSTOM_HOSTNAME_TOKEN",
  "GITHUB_RELEASE_APP_ID",
  "GITHUB_RELEASE_INSTALLATION_ID",
  "GITHUB_RELEASE_APP_KEY",
  // The content and outbound Workers' version check (ruling 121): its read token and the owner's record. Its switch,
  // CONTENT_VERSION_CHECK, is a plain variable, never a secret.
  "CONTENT_VERSIONS_TOKEN",
  "CONTENT_WORKER_VERSIONS",
];

function rustFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return rustFiles(path);
    return entry.isFile() && entry.name.endsWith(".rs") ? [path] : [];
  });
}

// A plain read of a const by name: `env.var(NAME)`, `setting(env, NAME)` or `crate::setting(&self.env, NAME)`.
const PLAIN_BY_NAME = /(?:\benv\s*\.\s*var|\bsetting)\s*\(\s*(?:&?[a-z_][a-z0-9_.]*\s*,\s*)?([A-Z][A-Z0-9_]*)\s*\)/g;

/** The names read both ways: as a secret in one place and plainly, by a literal or a const, in another. Each is an
 * error, since a name read both ways would be left out of the guarded names while a switch still reads it. */
export function mixedReads(sources) {
  const plain = new Set();
  const secrets = new Set();
  for (const text of Object.values(sources)) {
    const consts = new Map();
    for (const match of text.matchAll(CONST)) consts.set(match[1], match[2]);
    for (const match of text.matchAll(LITERAL_READ)) plain.add(match[1]);
    for (const match of text.matchAll(PLAIN_BY_NAME)) if (consts.has(match[1])) plain.add(consts.get(match[1]));
    for (const match of text.matchAll(SECRET_LITERAL)) secrets.add(match[1]);
    for (const match of text.matchAll(SECRET_BY_NAME)) if (consts.has(match[1])) secrets.add(consts.get(match[1]));
    for (const match of text.matchAll(CRATE_SECRET_LITERAL)) secrets.add(match[1]);
    for (const match of text.matchAll(CRATE_SECRET_BY_NAME)) if (consts.has(match[1])) secrets.add(consts.get(match[1]));
  }
  return [...plain].filter((name) => secrets.has(name)).sort();
}

/** The setting names in these sources, given as `{ path: text }`, sorted and without repeats. A name read as a secret
 * is left out; one read both as a secret and plainly is [`mixedReads`]'s, and refused before this is trusted. */
export function settingNames(sources) {
  const settings = new Set();
  const secrets = new Set();
  for (const text of Object.values(sources)) {
    const consts = new Map();
    for (const match of text.matchAll(CONST)) consts.set(match[1], match[2]);
    for (const match of text.matchAll(SECRET_LITERAL)) secrets.add(match[1]);
    for (const match of text.matchAll(SECRET_BY_NAME)) if (consts.has(match[1])) secrets.add(consts.get(match[1]));
    for (const match of text.matchAll(CRATE_SECRET_LITERAL)) secrets.add(match[1]);
    for (const match of text.matchAll(CRATE_SECRET_BY_NAME)) if (consts.has(match[1])) secrets.add(consts.get(match[1]));
    for (const match of text.matchAll(LITERAL_READ)) settings.add(match[1]);
    if (!READS_SETTING.test(text)) continue;
    for (const value of consts.values()) settings.add(value);
  }
  return [...settings].filter((name) => !secrets.has(name)).sort();
}

/** The names a deployed Worker must not hold as secrets: the setting names less those read only in test builds. */
export function guardedNames(sources) {
  return settingNames(sources).filter((name) => !FAILPOINTS_ONLY.includes(name));
}

/** The setting names under a source folder, or a reason they can't be had. */
export function settingNamesIn(dir) {
  let sources;
  try {
    sources = Object.fromEntries(rustFiles(dir).map((path) => [path, readFileSync(path, "utf8")]));
  } catch {
    return { problem: `${dir} can't be read, so which settings the API reads can't be told` };
  }
  const mixed = mixedReads(sources);
  if (mixed.length > 0) return { problem: `${dir} reads ${mixed.join(", ")} both as a secret and as plain configuration; read each name one way` };
  const all = settingNames(sources);
  const stale = FAILPOINTS_ONLY.filter((name) => !all.includes(name));
  if (stale.length > 0) return { problem: `FAILPOINTS_ONLY in scripts/setting-names.mjs names ${stale.join(", ")}, which ${dir} no longer reads as a setting` };
  const names = all.filter((name) => !FAILPOINTS_ONLY.includes(name));
  if (names.length === 0) return { problem: `${dir} gives no setting names, so the pattern or the folder is wrong` };
  // A floor, so a broken pattern can't pass by finding the wrong few: the release switch is always among them.
  if (!names.includes("RELEASES")) return { problem: `${dir} gives no RELEASES among its setting names, so the pattern or the folder is wrong` };
  return { names };
}

/** The secret names in `wrangler secret list --format json`'s output, or null if it isn't that. */
export function secretNames(output) {
  const text = String(output).trim();
  const attempts = [text];
  // Anything wrangler prints before the list, such as a banner, is skipped: the list starts on a line of its own.
  const start = text.search(/^\[/m);
  if (start > 0) attempts.push(text.slice(start));
  for (const attempt of attempts) {
    let list;
    try {
      list = JSON.parse(attempt);
    } catch {
      continue;
    }
    if (!Array.isArray(list)) return null;
    if (!list.every((item) => item !== null && typeof item === "object" && typeof item.name === "string")) return null;
    return list.map((item) => item.name);
  }
  return null;
}

/** Why the deploy must not go ahead, or null: a secret holds a setting's name, or the list can't be read. */
export function secretsProblem(settings, listOutput) {
  const names = secretNames(listOutput);
  if (names === null) return "the API Worker's secret list can't be read, so whether a secret holds a setting's name can't be told";
  const clashes = [...new Set(names.filter((name) => settings.includes(name)))].sort();
  if (clashes.length === 0) return null;
  return `the API Worker on staging holds ${clashes.length === 1 ? "a secret" : "secrets"} named ${clashes.join(", ")}, ` +
    "which the API reads as a plain setting, so it would switch a feature on whatever apps/api/wrangler.jsonc says. " +
    "Deleting it is the owner's to do; nothing on staging changed";
}

/** Which of RELEASE_SECRETS the list holds and which it doesn't, or a problem: the list can't be read, or a name in
 * RELEASE_SECRETS is one the source reads as plain configuration. */
export function releaseSecrets(settings, listOutput) {
  const switches = RELEASE_SECRETS.filter((name) => settings.includes(name));
  if (switches.length > 0) return { problem: `RELEASE_SECRETS in scripts/setting-names.mjs names ${switches.join(", ")}, which apps/api/src reads as plain configuration` };
  const names = secretNames(listOutput);
  if (names === null) return { problem: "the API Worker's secret list can't be read, so which release secrets it holds can't be told" };
  return { set: RELEASE_SECRETS.filter((name) => names.includes(name)), missing: RELEASE_SECRETS.filter((name) => !names.includes(name)) };
}

if (process.argv[1] && import.meta.url === (await import("node:url")).pathToFileURL(process.argv[1]).href) {
  const [mode, dir] = process.argv.slice(2);
  if (!["names", "check", "release"].includes(mode) || !dir) {
    console.log("Usage: node scripts/setting-names.mjs names|check|release <apps/api/src>");
    process.exit(2);
  }
  const found = settingNamesIn(dir);
  if (found.problem) {
    console.log(found.problem);
    process.exit(1);
  }
  if (mode === "names") {
    console.log(found.names.join("\n"));
  } else if (mode === "release") {
    const release = releaseSecrets(found.names, readFileSync(0, "utf8"));
    if (release.problem) {
      console.log(release.problem);
      process.exit(1);
    }
    console.log(`release (M6) secrets set: ${release.set.length} of ${RELEASE_SECRETS.length}${release.missing.length ? `; not set: ${release.missing.join(", ")}` : ""}`);
    if (release.set.length > 0) console.log("release (M6): their values can't be read here, so that CONTENT_ACCOUNT_ID isn't the podster.dev account and each token reaches only the second account or the content zone is the owner's check (docs/staging.md, \"Setting up release (M6)\")");
  } else {
    const problem = secretsProblem(found.names, readFileSync(0, "utf8"));
    if (problem) {
      console.log(problem);
      process.exit(1);
    }
  }
}
