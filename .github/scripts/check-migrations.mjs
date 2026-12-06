// Migrations are forward-only. A room or database that has run one never runs it again, so editing a merged one breaks
// whatever already ran it, and no test that starts from an empty schema notices.
//
//   node check-migrations.mjs <base-ref>     compares this checkout with what's merged at that ref
//   node check-migrations.mjs --self-test
//
// It covers the `Workspace` object's steps and both D1 folders. The `Principal` object's schemas use IF NOT EXISTS and
// have no version, so there's no list to compare.
//
// A room's steps 1 to 116 are `LEGACY_MIGRATIONS` in apps/api/src/store.rs, frozen: this refuses any change to that list,
// against both its pinned hash and the base. Steps from 117 on are files in apps/api/src/migrations/room/, named
// `NNNN_slug.sql` by step number (apps/api/build.rs builds them in). This refuses a merged file edited, removed or
// renamed, a name of another form, a duplicate number or slug, and a gap, so the files are always steps 117, 118 and so on.
//
// Two blind spots are accepted: the parser takes the first text that looks like the legacy list, so a decoy in a comment
// above it would be read instead, and SQL containing an escaped quote right before `];` would end the list early.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";

const STORE = "apps/api/src/store.rs";
const ROOM_FOLDER = "apps/api/src/migrations/room";
const D1_FOLDERS = ["apps/api/migrations", "apps/gateway/migrations"];
/** The first file's step: one after the legacy list's last. */
export const FIRST_FILE_STEP = 117;
/** The SHA-256 of the legacy list's text as `migrationList` reads it. It never changes. */
export const LEGACY_SHA256 = "40372178908d8e15671f187bb2e7692154705453ed6b9827e6b3e06f85ffc090";
/**
 * A file that isn't a step: `.gitkeep` (so git keeps the folder while it holds no step), any other hidden file such as
 * `.DS_Store`, and an editor's backup or swap file. apps/api/build.rs ignores the same names.
 */
export const ignoredName = (name) => name.startsWith(".") || name.endsWith("~") || /\.(swp|swo|swx|bak|orig|tmp)$/.test(name);

/**
 * The text of the room's legacy list, from a Rust source file: `const LEGACY_MIGRATIONS` only, unless `base` says the
 * source is a base from before the rename, where it falls back to the old `const MIGRATIONS`. This checkout is always
 * read without the fallback, so a `MIGRATIONS` copy beside an edited legacy list can't stand in for it.
 */
export function migrationList(source, { base = false } = {}) {
  const found = /const LEGACY_MIGRATIONS: &\[&str\] = &\[/.exec(source) ?? (base ? /const MIGRATIONS: &\[&str\] = &\[/.exec(source) : null);
  if (!found) return null;
  const open = source.indexOf("[\"", found.index);
  if (open < 0) return null;
  // rustfmt or a person may leave a trailing comma, and that isn't a change to any migration.
  const close = /"\s*,?\s*\];/.exec(source.slice(open));
  if (!close) return null;
  return source.slice(open + 1, open + close.index + 1);
}

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/** What's wrong with the legacy list: anything but exactly the pinned list, and the same as the base's. */
export function legacyProblems(merged, current, pinned = LEGACY_SHA256) {
  if (current === null) return [`${STORE}: couldn't find the LEGACY_MIGRATIONS list, so nothing was checked. Update this script if the list moved.`];
  const problems = [];
  const changed = `${STORE}: LEGACY_MIGRATIONS changed. Steps 1 to 116 are frozen: restore them exactly, and add a new step as a file in ${ROOM_FOLDER}/.`;
  if (sha256(current) !== pinned) problems.push(changed);
  else if (merged !== null && merged !== current) problems.push(changed);
  return problems;
}

/** A room migration file's step number and slug, when its name is `NNNN_slug.sql`. */
export function roomStepOf(name) {
  const found = /^(\d{4})_([a-z0-9_]+)\.sql$/.exec(name);
  return found ? { step: Number(found[1]), slug: found[2] } : null;
}

/**
 * What's wrong with the room's migration files. `merged` and `current` map each file name in the folder to its text, at
 * the base and in this checkout.
 */
export function roomFileProblems(merged, current) {
  const problems = [];
  for (const [name, text] of merged) {
    if (ignoredName(name)) continue;
    if (!current.has(name)) problems.push(`${ROOM_FOLDER}/${name}: a merged room migration was removed or renamed. Restore it; a fix is a new step.`);
    else if (current.get(name) !== text) problems.push(`${ROOM_FOLDER}/${name}: a merged room migration changed. Restore it exactly and add a new step instead.`);
  }
  const steps = [];
  for (const name of [...current.keys()].sort()) {
    if (ignoredName(name)) continue;
    const parsed = roomStepOf(name);
    if (!parsed) problems.push(`${ROOM_FOLDER}/${name}: a room migration is named NNNN_slug.sql, with a 4-digit step number and a slug of a-z, 0-9 and _.`);
    else steps.push({ name, ...parsed });
  }
  const slugs = new Map();
  for (const { name, slug } of steps) {
    if (slugs.has(slug)) problems.push(`${ROOM_FOLDER}/${name}: the slug ${slug} is also ${slugs.get(slug)}'s, and specs cite a step by its slug. Name it apart.`);
    else slugs.set(slug, name);
  }
  const seen = new Map();
  for (const { name, step } of steps) {
    if (seen.has(step)) problems.push(`${ROOM_FOLDER}/${name}: step ${step} is also ${seen.get(step)}. Each step has one number; take the next free one.`);
    else seen.set(step, name);
  }
  const numbers = [...seen.keys()].sort((a, b) => a - b);
  numbers.forEach((step, index) => {
    const expected = FIRST_FILE_STEP + index;
    if (step !== expected) problems.push(`${ROOM_FOLDER}/${seen.get(step)}: a gap. The next room migration after step ${expected - 1} is step ${expected}; rename it.`);
  });
  return problems;
}

/** A D1 migration runs in name order, so one sorting before a merged one could run out of order or be skipped. */
export function misplacedFiles(merged, current) {
  const last = merged.toSorted().at(-1);
  if (last === undefined) return [];
  return current.filter((name) => !merged.includes(name) && name <= last);
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

function mergedFolder(base, folder) {
  const names = git("ls-tree", "--name-only", base, `${folder}/`).split("\n").filter(Boolean);
  return new Map(names.map((path) => [path.slice(folder.length + 1), git("show", `${base}:${path}`)]));
}

function currentFolder(folder) {
  if (!existsSync(folder)) return new Map();
  return new Map(readdirSync(folder).map((name) => [name, readFileSync(`${folder}/${name}`, "utf8")]));
}

export function check(base) {
  const problems = [];
  problems.push(...legacyProblems(migrationList(git("show", `${base}:${STORE}`), { base: true }), migrationList(readFileSync(STORE, "utf8"))));
  problems.push(...roomFileProblems(mergedFolder(base, ROOM_FOLDER), currentFolder(ROOM_FOLDER)));
  for (const folder of D1_FOLDERS) {
    const mergedFiles = git("ls-tree", "--name-only", base, `${folder}/`).split("\n").filter(Boolean);
    for (const name of misplacedFiles(mergedFiles, readdirSync(folder).map((file) => `${folder}/${file}`))) {
      problems.push(`${name}: a new D1 migration has to sort after every merged one. Rename it.`);
    }
    for (const name of mergedFiles) {
      if (!existsSync(name)) problems.push(`${name}: a merged D1 migration was removed.`);
      else if (readFileSync(name, "utf8") !== git("show", `${base}:${name}`)) problems.push(`${name}: a merged D1 migration changed. Add a new file instead.`);
    }
  }
  return problems;
}

function selfTest() {
  const source = (body, name = "LEGACY_MIGRATIONS") => `fn a() {}\nconst ${name}: &[&str] = &[${body}];\nfn b() {}\n`;
  const legacy = '"\nCREATE TABLE a (x);\n", "\nALTER TABLE a ADD y;\nCREATE TABLE b (z);\n"';
  const list = migrationList(source(legacy));
  const pinned = sha256(legacy);
  const legacyFails = (merged, current) => legacyProblems(merged, current, pinned).length > 0;
  const files = (entries) => new Map(entries);
  const first = ["0117_first.sql", "CREATE TABLE IF NOT EXISTS c (w);\n"];
  const second = ["0118_second.sql", "CREATE TABLE IF NOT EXISTS d (v);\n"];
  const fileFails = (merged, current, says) => roomFileProblems(files(merged), files(current)).some((problem) => problem.includes(says));
  const cases = [
    // Reading the legacy list.
    ["found", list === legacy],
    ["found under the old name, in a base before the rename", migrationList(source(legacy, "MIGRATIONS"), { base: true }) === legacy],
    ["not found under the old name in this checkout", migrationList(source(legacy, "MIGRATIONS")) === null],
    // A decoy: an untouched copy under the old name, above an edited legacy list. This checkout's list is the edited one.
    ["a MIGRATIONS decoy beside an edited legacy list", legacyFails(legacy, migrationList(`${source(legacy, "MIGRATIONS")}${source(legacy.replace("(z)", "(q)"))}`))],
    ["a base holding both names reads the legacy one", migrationList(`${source('"\nDECOY;\n"', "MIGRATIONS")}${source(legacy)}`, { base: true }) === legacy],
    ["no list", migrationList("fn a() {}") === null],
    ["a trailing comma in the source", migrationList(source(`${legacy},\n`)) === legacy],
    // The legacy list never changes.
    ["the legacy list unchanged", !legacyFails(legacy, legacy)],
    ["the legacy list unchanged, from a base that names it MIGRATIONS", !legacyFails(migrationList(source(legacy, "MIGRATIONS"), { base: true }), list)],
    ["a step added to the legacy list", legacyFails(legacy, `${legacy}, "\nCREATE TABLE c (w);\n"`)],
    ["a legacy step edited", legacyFails(legacy, legacy.replace("(z)", "(q)"))],
    ["a legacy step removed", legacyFails(legacy, '"\nCREATE TABLE a (x);\n"')],
    ["a legacy step split", legacyFails(legacy, legacy.replace("\nCREATE TABLE b", '\n", "\nCREATE TABLE b'))],
    ["the legacy order changed", legacyFails(legacy, '"\nALTER TABLE a ADD y;\nCREATE TABLE b (z);\n", "\nCREATE TABLE a (x);\n"')],
    ["the base's legacy list differs from this one", legacyFails('"\nCREATE TABLE a (x);\n"', legacy)],
    ["no legacy list", legacyFails(legacy, null)],
    ["the real pin is a 64-digit hash", /^[0-9a-f]{64}$/.test(LEGACY_SHA256)],
    // Room migration files.
    ["no files", roomFileProblems(files([]), files([[".gitkeep", ""]])).length === 0],
    ["stray system and editor files are ignored", roomFileProblems(files([first]), files([first, [".DS_Store", "x"], [".0118_next.sql.swp", "x"], ["0118_next.sql~", "x"], ["0117_first.sql.orig", "x"]])).length === 0],
    ["a first file, step 117", roomFileProblems(files([]), files([first])).length === 0],
    ["a file added after the merged ones", roomFileProblems(files([first]), files([first, second])).length === 0],
    ["a merged file edited", fileFails([first], [[first[0], first[1].replace("(w)", "(q)")]], "changed")],
    ["a merged file deleted", fileFails([first, second], [first], "removed or renamed")],
    ["a merged file renamed", fileFails([first], [["0117_renamed.sql", first[1]]], "removed or renamed")],
    ["a duplicate number", fileFails([first], [first, ["0117_again.sql", "SELECT 1;\n"]], "is also")],
    ["a gap", fileFails([first], [first, ["0119_skipped.sql", "SELECT 1;\n"]], "a gap")],
    ["a first file that isn't step 117", fileFails([], [["0118_early.sql", "SELECT 1;\n"]], "a gap")],
    ["a file numbered among the legacy steps", fileFails([], [["0116_legacy.sql", "SELECT 1;\n"]], "a gap")],
    ["a slug used twice", fileFails([first], [first, ["0118_first.sql", "SELECT 1;\n"]], "is also 0117_first.sql's")],
    ["a name of another form", fileFails([], [["117_short.sql", "SELECT 1;\n"]], "is named NNNN_slug.sql")],
    ["a slug with a capital", fileFails([], [["0117_Bad.sql", "SELECT 1;\n"]], "is named NNNN_slug.sql")],
    ["a step and slug read", roomStepOf("0117_task_labels.sql")?.step === 117 && roomStepOf("0117_task_labels.sql")?.slug === "task_labels"],
    // D1 folders.
    ["a new file after the merged ones", misplacedFiles(["0001_a.sql", "0002_b.sql"], ["0001_a.sql", "0002_b.sql", "0003_c.sql"]).length === 0],
    ["a new file between merged ones", misplacedFiles(["0001_a.sql", "0002_b.sql"], ["0001_a.sql", "0001a_insert.sql", "0002_b.sql"]).join() === "0001a_insert.sql"],
    ["no merged files", misplacedFiles([], ["0001_a.sql"]).length === 0],
  ];
  const failed = cases.filter(([, passed]) => !passed).map(([name]) => name);
  if (failed.length) throw new Error(`self-test failed: ${failed.join(", ")}`);
  console.log(`${cases.length} self-test cases pass`);
}

const [arg] = process.argv.slice(2);
if (arg === "--self-test") selfTest();
else if (!arg) {
  console.error("usage: node check-migrations.mjs <base-ref> | --self-test");
  process.exit(2);
} else {
  const problems = check(arg);
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log(`merged migrations at ${arg} are unchanged`);
}
