#![allow(clippy::unwrap_used, clippy::indexing_slicing)]
//! Workroom tags (issue 782, ruling 3): trimmed, lowercased, capped per tag and per room.
use podster_core::tags::*;

#[test]
fn a_tag_is_trimmed_and_lowercased() {
    assert_eq!(normalize_tag("  Rust ").unwrap(), "rust");
    assert_eq!(normalize_tag("Web Apps").unwrap(), "web apps");
    assert_eq!(normalize_tag("ÉCOLE").unwrap(), "école");
}

#[test]
fn a_tag_holds_1_to_32_characters_and_no_control_character() {
    assert_eq!(normalize_tag(""), Err(TagError::InvalidArgument));
    assert_eq!(normalize_tag("   "), Err(TagError::InvalidArgument));
    assert_eq!(
        normalize_tag(&"a".repeat(MAX_TAG_CHARS)).unwrap().len(),
        MAX_TAG_CHARS
    );
    assert_eq!(
        normalize_tag(&"a".repeat(MAX_TAG_CHARS + 1)),
        Err(TagError::InvalidArgument)
    );
    // Characters, not bytes: 32 two-byte letters fit.
    assert!(normalize_tag(&"é".repeat(MAX_TAG_CHARS)).is_ok());
    // Trimmed first, so surrounding spaces don't count.
    assert!(normalize_tag(&format!("  {}  ", "a".repeat(MAX_TAG_CHARS))).is_ok());
    for bad in ["a\nb", "a\tb", "a\u{0}b", "a\u{7f}b"] {
        assert_eq!(
            normalize_tag(bad),
            Err(TagError::InvalidArgument),
            "{bad:?}"
        );
    }
}

#[test]
fn a_set_keeps_its_order_and_each_tag_once() {
    assert_eq!(
        normalize_tags(["Rust", "web", " rust ", "WEB", "api"]).unwrap(),
        ["rust", "web", "api"]
    );
    assert!(normalize_tags(Vec::<&str>::new()).unwrap().is_empty());
}

#[test]
fn a_room_holds_at_most_10_tags() {
    let ten: Vec<String> = (0..MAX_TAGS).map(|i| format!("t{i}")).collect();
    assert_eq!(
        normalize_tags(ten.iter().map(String::as_str))
            .unwrap()
            .len(),
        MAX_TAGS
    );
    let eleven: Vec<String> = (0..=MAX_TAGS).map(|i| format!("t{i}")).collect();
    assert_eq!(
        normalize_tags(eleven.iter().map(String::as_str)),
        Err(TagError::LimitExceeded)
    );
    // Duplicates are counted once, after lowercasing.
    let mut repeated = ten.clone();
    repeated.push("T0".into());
    assert_eq!(
        normalize_tags(repeated.iter().map(String::as_str))
            .unwrap()
            .len(),
        MAX_TAGS
    );
}

#[test]
fn one_bad_tag_refuses_the_whole_set() {
    assert_eq!(normalize_tags(["ok", ""]), Err(TagError::InvalidArgument));
    assert_eq!(
        normalize_tags(["ok", "x\ny"]),
        Err(TagError::InvalidArgument)
    );
}

#[test]
fn errors_have_stable_codes() {
    assert_eq!(TagError::InvalidArgument.code(), "invalid_argument");
    assert_eq!(TagError::LimitExceeded.code(), "limit_exceeded");
}

#[test]
fn a_long_list_stops_at_the_first_tag_past_the_limit() {
    // 100,000 distinct tags: refused at the eleventh, without deduplicating the rest.
    let many: Vec<String> = (0..100_000).map(|i| format!("t{i}")).collect();
    assert_eq!(
        normalize_tags(many.iter().map(String::as_str)),
        Err(TagError::LimitExceeded)
    );
    // A bad tag after the limit isn't looked at; one before it still refuses the set as invalid.
    let mut late: Vec<String> = (0..=MAX_TAGS).map(|i| format!("t{i}")).collect();
    late.push(String::new());
    assert_eq!(
        normalize_tags(late.iter().map(String::as_str)),
        Err(TagError::LimitExceeded)
    );
    // Repeats of tags already kept never count toward the limit, however many.
    let repeats = std::iter::repeat_n("same", 100_000);
    assert_eq!(normalize_tags(repeats).unwrap(), ["same"]);
}
