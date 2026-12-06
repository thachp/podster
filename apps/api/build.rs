//! The room's migration steps from 117 on, one file each in `src/migrations/room/`, named `NNNN_slug.sql` by step number.
//!
//! Steps 1 to 116 are `store::LEGACY_MIGRATIONS`, frozen. Each later step is its own file, so two PRs that each add one
//! touch different files and no shared list. This writes `room_migrations.rs` into `OUT_DIR`, which `store.rs` includes:
//! every file's number, slug and SQL, sorted by number. It refuses a name of another form, a duplicate number, a gap,
//! and a first file that isn't step 117, so a build can't run steps out of order or skip one. A room's version stays the
//! count of steps it has run, so rooms migrated before the files existed are unaffected.
//!
//! `.github/scripts/check-migrations.mjs` refuses the same mistakes in CI, and a merged file edited, removed or renamed.
use std::{env, fmt::Write as _, fs, path::Path};

/// The step the first file is: one after the last of `store::LEGACY_MIGRATIONS`, whose length `store.rs` asserts.
const FIRST_FILE_STEP: u32 = 117;
const DIR: &str = "src/migrations/room";

/// A file's step number and slug, when its name is `NNNN_slug.sql` with a slug of lowercase letters, digits and `_`.
fn parse(name: &str) -> Option<(u32, &str)> {
    let (number, slug) = name.strip_suffix(".sql")?.split_once('_')?;
    let valid_number = number.len() == 4 && number.bytes().all(|b| b.is_ascii_digit());
    let valid_slug = !slug.is_empty()
        && slug
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_');
    if !valid_number || !valid_slug {
        return None;
    }
    Some((number.parse().ok()?, slug))
}

/// A file that isn't a step and never will be: `.gitkeep` (so git keeps the folder while it holds no step), any other
/// hidden file such as `.DS_Store` or an editor's `.name.swp`, and an editor's backup or swap file. Ignored, not refused,
/// so a stray one on a machine doesn't fail the build. `.github/scripts/check-migrations.mjs` ignores the same names.
fn ignored(name: &str) -> bool {
    name.starts_with('.')
        || name.ends_with('~')
        || [".swp", ".swo", ".swx", ".bak", ".orig", ".tmp"]
            .iter()
            .any(|suffix| name.ends_with(suffix))
}

fn main() -> Result<(), String> {
    println!("cargo:rerun-if-changed={DIR}");
    let var = |name: &str| env::var(name).map_err(|e| format!("{name}: {e}"));
    let root = Path::new(&var("CARGO_MANIFEST_DIR")?).join(DIR);
    let mut steps: Vec<(u32, String, String)> = Vec::new();
    for entry in fs::read_dir(&root).map_err(|e| format!("{DIR}: {e}"))? {
        let entry = entry.map_err(|e| format!("{DIR}: {e}"))?;
        let name = entry
            .file_name()
            .into_string()
            .map_err(|n| format!("{DIR}: a file name that isn't UTF-8: {n:?}"))?;
        if ignored(&name) {
            continue;
        }
        let Some((number, slug)) = parse(&name) else {
            return Err(format!("{DIR}/{name}: a room migration is named NNNN_slug.sql, with a 4-digit step number and a slug of a-z, 0-9 and _"));
        };
        let path = entry.path();
        let sql = fs::read_to_string(&path).map_err(|e| format!("{DIR}/{name}: {e}"))?;
        if sql.trim().is_empty() {
            return Err(format!("{DIR}/{name}: an empty migration"));
        }
        let path = path
            .to_str()
            .ok_or_else(|| format!("{DIR}/{name}: a path that isn't UTF-8"))?
            .to_string();
        steps.push((number, slug.to_string(), path));
    }
    steps.sort();
    let mut out = String::from(
        "/// The room's migration steps from 117 on, from `src/migrations/room/` (apps/api/build.rs): step number, slug and SQL.\npub(crate) const FILE_MIGRATIONS: &[(u32, &str, &str)] = &[\n",
    );
    let mut previous = None;
    for (expected, (number, slug, path)) in (FIRST_FILE_STEP..).zip(&steps) {
        if *number != expected {
            let why = if previous == Some(*number) {
                "a second file with that number"
            } else {
                "a gap or a number out of sequence"
            };
            return Err(format!("{DIR}: step {number:04} ({slug}) is {why}; the next room migration is step {expected:04}"));
        }
        previous = Some(*number);
        writeln!(out, "    ({number}, {slug:?}, include_str!({path:?})),")
            .map_err(|e| e.to_string())?;
    }
    out.push_str("];\n");
    let target = Path::new(&var("OUT_DIR")?).join("room_migrations.rs");
    fs::write(&target, out).map_err(|e| format!("{}: {e}", target.display()))
}
