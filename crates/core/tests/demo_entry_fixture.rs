#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! The Demo form of a serve entry (issue 979, slices G4b-2 and G5): `demo:<room|open>:<gate ID>:<epoch>:<script>`. The
//! vectors are `packages/contracts/serve-entry.fixture.json`'s, which the content Worker is tested against too, so the
//! two readers can't drift apart. Read as `preview_entry_fixture.rs` reads it, without a JSON parser.

use podster_core::demo::{
    demo_entry_script, demo_entry_value, demo_script_owner, DemoEntry, DemoGate, DEMO_MARK,
};
use podster_core::serve_entry::{default_entry_script, preview_entry_script};

const FIXTURE: &str = include_str!("../../../packages/contracts/serve-entry.fixture.json");

fn strings(name: &str) -> Vec<&'static str> {
    let Some(start) = FIXTURE.find(&format!("\"{name}\": [")) else {
        return Vec::new();
    };
    let rest = FIXTURE.get(start..).unwrap_or_default();
    let (Some(open), Some(close)) = (rest.find('['), rest.find(']')) else {
        return Vec::new();
    };
    rest.get(open + 1..close)
        .unwrap_or_default()
        .split('"')
        .skip(1)
        .step_by(2)
        .collect()
}

fn scalar(name: &str) -> &'static str {
    let Some(start) = FIXTURE.find(&format!("\"{name}\": \"")) else {
        return "";
    };
    FIXTURE
        .get(start + name.len() + 5..)
        .and_then(|rest| rest.split('"').next())
        .unwrap_or_default()
}

#[test]
fn the_demo_mark_is_the_fixtures() {
    assert_eq!(scalar("demo_mark"), DEMO_MARK);
    assert_eq!(DEMO_MARK, "demo:");
    assert_eq!(
        scalar("demo_script_name_pattern"),
        "^[a-z0-9]{1,26}[.]drv_[0-9a-f]{32}$"
    );
}

#[test]
fn every_valid_demo_entry_reads_back_and_is_written_exactly_so() {
    let valid = strings("valid_demo_entries");
    assert!(valid.len() >= 5);
    for value in valid {
        let Some(DemoEntry {
            gate,
            gate_id,
            epoch,
            script,
        }) = demo_entry_script(value)
        else {
            panic!("{value:?} should be a Demo entry");
        };
        assert!(demo_script_owner(script).is_some());
        assert_eq!(
            demo_entry_value(gate, gate_id, epoch, script).as_deref(),
            Some(value)
        );
        let word = if gate == DemoGate::Open {
            "open"
        } else {
            "room"
        };
        assert!(value.starts_with(&format!("demo:{word}:")), "{value:?}");
    }
}

#[test]
fn every_invalid_demo_entry_is_refused() {
    let invalid = strings("invalid_demo_entries");
    assert!(invalid.len() >= 40);
    assert!(invalid.contains(&""));
    for value in invalid {
        assert_eq!(demo_entry_script(value), None, "{value:?}");
    }
}

/// The three forms cross: no Demo entry reads as a production or a preview entry, and neither reads as a Demo entry, so
/// no namespace's script is ever named through another's host.
#[test]
fn demo_production_and_preview_entries_never_read_as_each_other() {
    for value in strings("valid_demo_entries") {
        assert_eq!(default_entry_script(value), None, "{value:?}");
        assert_eq!(preview_entry_script(value), None, "{value:?}");
    }
    for value in strings("valid_script_names")
        .into_iter()
        .chain(strings("valid_code_entries"))
        .chain(strings("valid_preview_entries"))
        .chain(strings("valid_custom_entries"))
        .chain(strings("valid_preview_custom_entries"))
    {
        assert_eq!(demo_entry_script(value), None, "{value:?}");
    }
}
