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

fn main() {
    println!("cargo:rerun-if-changed={DIR}");
    let root = Path::new(&env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR")).join(DIR);
    let mut steps: Vec<(u32, String, String)> = Vec::new();
    for entry in fs::read_dir(&root).unwrap_or_else(|e| panic!("{DIR}: {e}")) {
        let entry = entry.unwrap_or_else(|e| panic!("{DIR}: {e}"));
        let name = entry
            .file_name()
            .into_string()
            .unwrap_or_else(|n| panic!("{DIR}: a file name that isn't UTF-8: {n:?}"));
        // Only there so git keeps the folder while it holds no step.
        if name == ".gitkeep" {
            continue;
        }
        let Some((number, slug)) = parse(&name) else {
            panic!("{DIR}/{name}: a room migration is named NNNN_slug.sql, with a 4-digit step number and a slug of a-z, 0-9 and _");
        };
        let path = entry.path();
        let sql = fs::read_to_string(&path).unwrap_or_else(|e| panic!("{DIR}/{name}: {e}"));
        if sql.trim().is_empty() {
            panic!("{DIR}/{name}: an empty migration");
        }
        steps.push((
            number,
            slug.to_string(),
            path.to_str().expect("a UTF-8 path").to_string(),
        ));
    }
    steps.sort();
    let mut out = String::from(
        "/// The room's migration steps from 117 on, from `src/migrations/room/` (apps/api/build.rs): step number, slug and SQL.\npub(crate) const FILE_MIGRATIONS: &[(u32, &str, &str)] = &[\n",
    );
    for (index, (number, slug, path)) in steps.iter().enumerate() {
        let expected = FIRST_FILE_STEP + index as u32;
        if *number != expected {
            let why = if index > 0 && steps[index - 1].0 == *number {
                "a second file with that number"
            } else {
                "a gap or a number out of sequence"
            };
            panic!("{DIR}: step {number:04} ({slug}) is {why}; the next room migration is step {expected:04}");
        }
        writeln!(out, "    ({number}, {slug:?}, include_str!({path:?})),")
            .expect("write to a String");
    }
    out.push_str("];\n");
    let target = Path::new(&env::var("OUT_DIR").expect("OUT_DIR")).join("room_migrations.rs");
    fs::write(&target, out).unwrap_or_else(|e| panic!("{}: {e}", target.display()));
}
