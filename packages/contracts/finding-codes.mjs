// Every finding code operators' record can be given is one the operator alerts decide on (ruling 123's addendum): each
// code `reconcile::record` is called with is in `podster_core::operator_alert::CODES`, tiered or explicitly pulled only, so
// no new finding goes unseen by the alerts' tiering. A text scan, so it reads the call sites as written:
//
// - In the files that write the record themselves (reconcile.rs, store_reconcile.rs, repo_ceiling.rs, worker_versions.rs): the code argument
//   of `record(sql, …)`, `….finding(sql, …)` and `tell(sql, …)`.
// - In those files, the files that send a finding to the record (those naming `FINDING_PATH`), and a room's takedown answer
//   (workspace/takedown.rs): each `"code": …, "subject": …` object.
//
// A code written as a string is read as it is. One named by a constant is resolved from the `const NAME: &str = "…";`
// definitions in apps/api/src and crates/core/src. A variable is allowed only if FORWARDED names it, with the codes it
// can hold; any other variable, or a constant that can't be resolved, is a problem, so a new call site can't hide.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Variables that carry a finding code to the record, each with the codes it may hold; [] for one that only forwards. */
export const FORWARDED = {
  // `keep`, `Counts::take` and `store_reconcile::tell` pass on what their own callers gave, which this scan reads there.
  code: [],
  // reconcile.rs, a key or a script that keeps failing.
  told: ["script_keeps_failing", "entry_keeps_failing"],
  // reconcile.rs, the stop key's recheck (content_stop.rs).
  differs: ["stop_key_differs", "stop_key_without_stop"],
};
const WRITERS = ["reconcile.rs", "store_reconcile.rs", "repo_ceiling.rs", "worker_versions.rs"];
const WRITE_CALL = /\b(?:record|finding|tell)\(\s*&?sql,\s*([^,\s()]+)\s*,/g;
const SENT_OBJECT = /"code":\s*([^,\s}]+),\s*"subject":/g;
const CONST = /const\s+([A-Z][A-Z0-9_]*)\s*:\s*&(?:'static\s+)?str\s*=\s*"([^"]*)"\s*;/g;

/**
 * `sources` maps a path under apps/api/src (as `reconcile.rs` or `workspace/takedown.rs`) to its text; `coreSources` is the
 * text of crates/core/src's files. Answers `{ codes, problems }`: every code found, and what couldn't be read.
 */
export function scanFindingCodes(sources, coreSources) {
  const consts = new Map();
  for (const text of [...Object.values(sources), ...coreSources]) {
    for (const [, name, value] of text.matchAll(CONST)) (consts.get(name) ?? consts.set(name, new Set()).get(name)).add(value);
  }
  const codes = new Set();
  const problems = [];
  const resolve = (file, written) => {
    const literal = /^"([a-z0-9_]+)"$/.exec(written);
    if (literal) return codes.add(literal[1]);
    const name = written.split("::").pop();
    if (/^[a-z_][a-z0-9_]*$/.test(name)) {
      if (!(name in FORWARDED)) problems.push(`${file}: a finding code from the variable ${name}, which FORWARDED doesn't name`);
      else for (const code of FORWARDED[name]) codes.add(code);
      return;
    }
    const values = consts.get(name);
    if (!values || values.size !== 1) problems.push(`${file}: the finding code ${written} doesn't resolve to one constant`);
    else codes.add([...values][0]);
  };
  for (const [file, text] of Object.entries(sources)) {
    if (file === "operator_alerts.rs") continue;
    if (WRITERS.includes(file)) for (const [, written] of text.matchAll(WRITE_CALL)) resolve(file, written);
    if (WRITERS.includes(file) || text.includes("FINDING_PATH") || file === "workspace/takedown.rs") for (const [, written] of text.matchAll(SENT_OBJECT)) resolve(file, written);
  }
  return { codes, problems };
}

/** The codes in core's CODES table, tiered or not. */
export function coreCodes(operatorAlertSource) {
  return new Set([...operatorAlertSource.matchAll(/^\s*\("([a-z0-9_]+)", (?:Some|None)/gm)].map((m) => m[1]));
}

const rustFiles = (dir) => readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith(".rs"));

/** The check against the repository itself. */
export function findingCodeProblems(root) {
  const api = join(root, "apps/api/src");
  const core = join(root, "crates/core/src");
  const sources = Object.fromEntries(rustFiles(api).map((f) => [f, readFileSync(join(api, f), "utf8")]));
  const { codes, problems } = scanFindingCodes(sources, rustFiles(core).map((f) => readFileSync(join(core, f), "utf8")));
  const known = coreCodes(readFileSync(join(core, "operator_alert.rs"), "utf8"));
  // So a scan that stopped matching can't pass by finding nothing.
  for (const expected of ["stop_key_differs", "stripe_dispute_unrouted", "store_orphan", "script_binding_foreign", "host_refused", "release_branch_unexpected", "entry_keeps_failing", "repo_unpublish_held", "worker_version_differs"]) {
    if (!codes.has(expected)) problems.push(`finding codes: the scan didn't find ${expected}`);
  }
  for (const code of codes) if (!known.has(code)) problems.push(`operator_alert.rs: the finding code ${code} isn't in CODES, tiered or pulled only`);
  return problems;
}
