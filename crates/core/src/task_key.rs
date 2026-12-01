//! A task's key (issue 793; the architect's ruling 7 of 2026-12-01): a short, readable name such as `CE-42`, made of the
//! room's board prefix and a number the room counts up.
//!
//! - **One prefix a room.** It's worked out from the room's name by [`prefix_from_name`] when the room's first task is
//!   made, or when the room's schema step 74 finds tasks already there, and is then fixed: a rename of the room changes
//!   nothing about a key already given, nor the prefix of the next one. Two rooms may have the same prefix: a key names a
//!   task only within its own room, as a task's ID is always looked up in its room.
//! - **One number a task.** The room's counter gives the next number in the transaction that makes the task, so two tasks
//!   never share one, and a number is never given again, even after its task is canceled.
//! - **A key is a label.** It authorizes nothing, and every read that shows one has already decided the reader may see the
//!   task. Links and commands keep using the task's ID.

/// The fewest characters a prefix has.
pub const MIN_PREFIX_LEN: usize = 2;
/// The most characters a prefix has. One worked out from a name has at most [`DERIVED_PREFIX_LEN`].
pub const MAX_PREFIX_LEN: usize = 5;
/// The most characters [`prefix_from_name`] takes.
pub const DERIVED_PREFIX_LEN: usize = 4;
/// The prefix of a room whose name gives none, such as a name with no ASCII letters.
pub const FALLBACK_PREFIX: &str = "TASK";

/// Whether `prefix` is one: two to five of `A`–`Z` and `0`–`9`, starting with a letter.
pub fn valid_prefix(prefix: &str) -> bool {
    let bytes = prefix.as_bytes();
    (MIN_PREFIX_LEN..=MAX_PREFIX_LEN).contains(&bytes.len())
        && bytes.first().is_some_and(u8::is_ascii_uppercase)
        && bytes
            .iter()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}

/// A room's prefix from its name: the initials of its words, up to four, as `Customer Experience` gives `CE`; or, for a
/// name of one word, its first three letters and digits, as `Podster` gives `POD`. A word is a run of ASCII letters and
/// digits, and a prefix never starts with a digit. A name that gives fewer than two characters gets [`FALLBACK_PREFIX`].
pub fn prefix_from_name(name: &str) -> String {
    let words: Vec<&str> = name
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect();
    let trim = |s: String| -> String {
        s.trim_start_matches(|c: char| c.is_ascii_digit())
            .to_ascii_uppercase()
    };
    if words.len() >= 2 {
        let initials = trim(
            words
                .iter()
                .filter_map(|w| w.chars().next())
                .take(DERIVED_PREFIX_LEN)
                .collect(),
        );
        if initials.len() >= MIN_PREFIX_LEN {
            return initials;
        }
    }
    if let Some(word) = words
        .iter()
        .find(|w| w.starts_with(|c: char| c.is_ascii_alphabetic()))
    {
        let start: String = word
            .chars()
            .take(3)
            .collect::<String>()
            .to_ascii_uppercase();
        if start.len() >= MIN_PREFIX_LEN {
            return start;
        }
    }
    FALLBACK_PREFIX.to_string()
}

/// A task's key from its room's prefix and its number, as `CE-42`.
pub fn format_key(prefix: &str, number: u64) -> String {
    format!("{prefix}-{number}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn initials_of_several_words() {
        assert_eq!(prefix_from_name("Customer Experience"), "CE");
        assert_eq!(prefix_from_name("Hello World room"), "HWR");
        assert_eq!(prefix_from_name("orders-page v2"), "OPV");
        assert_eq!(prefix_from_name("A very long room name here"), "AVLR");
        assert_eq!(prefix_from_name("Café Orders"), "CO");
    }

    #[test]
    fn one_word_gives_its_start() {
        assert_eq!(prefix_from_name("Podster"), "POD");
        assert_eq!(prefix_from_name("ux"), "UX");
        assert_eq!(prefix_from_name("  checkout  "), "CHE");
    }

    #[test]
    fn never_starts_with_a_digit() {
        assert_eq!(prefix_from_name("2026 roadmap"), "ROA");
        assert_eq!(prefix_from_name("3 Little Pigs"), "LP");
        assert_eq!(prefix_from_name("Q4 plan"), "QP");
    }

    #[test]
    fn falls_back_when_the_name_gives_too_little() {
        assert_eq!(prefix_from_name(""), FALLBACK_PREFIX);
        assert_eq!(prefix_from_name("A"), FALLBACK_PREFIX);
        assert_eq!(prefix_from_name("2026"), FALLBACK_PREFIX);
        assert_eq!(prefix_from_name("注文ページ"), FALLBACK_PREFIX);
        assert_eq!(prefix_from_name("!!!"), FALLBACK_PREFIX);
    }

    #[test]
    fn every_derived_prefix_is_valid() {
        for name in [
            "Customer Experience",
            "Podster",
            "2026 roadmap",
            "",
            "注文ページ",
            "a b",
            "x1 y2 z3 w4 v5",
            "9a",
            "a9",
        ] {
            let prefix = prefix_from_name(name);
            assert!(valid_prefix(&prefix), "{name:?} gave {prefix:?}");
        }
    }

    #[test]
    fn checks_a_prefix() {
        assert!(valid_prefix("CE"));
        assert!(valid_prefix("TASK"));
        assert!(valid_prefix("A1B2C"));
        assert!(!valid_prefix("C"));
        assert!(!valid_prefix("ABCDEF"));
        assert!(!valid_prefix("ce"));
        assert!(!valid_prefix("1CE"));
        assert!(!valid_prefix("C-E"));
        assert!(!valid_prefix(""));
    }

    #[test]
    fn formats_a_key() {
        assert_eq!(format_key("CE", 42), "CE-42");
        assert_eq!(format_key("POD", 1), "POD-1");
    }
}
