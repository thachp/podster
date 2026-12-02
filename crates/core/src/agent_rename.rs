//! Renaming an agent (issue 847, the architect's ruling 11 of 2026-12-02): what a new display name may be, and whether a
//! rename writes anything. Who may is `podster_policy::agent_rename`'s; the agent's own Principal commits the change.
//!
//! A rename changes the display name only. The agent's ID, connection, credentials, rooms, roles, grants, tasks and
//! history stay as they are. Names aren't unique within an organization, so two agents may share one for a while, and a
//! swapped pair can be put right in any order, through a temporary name or not. Asking for the name it already has
//! changes nothing and is answered as it stands, so a retry is harmless.

/// The most a name may hold, in UTF-8 bytes: the limit registration already has, so every registered name fits.
pub const MAX_NAME_BYTES: usize = 200;

/// Why a name can't be used.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RenameRefusal {
    /// Empty once trimmed, too long, or with a character a one-line name mustn't hold.
    InvalidName,
}

impl RenameRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            RenameRefusal::InvalidName => "invalid_argument",
        }
    }

    /// The status the API answers with.
    pub fn status(self) -> u16 {
        400
    }
}

/// What to commit.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RenameChange {
    /// Write this name, with `agent.renamed`.
    Rename(String),
    /// It already has this name: nothing to write.
    Unchanged,
}

/// A character a display name mustn't hold: a control character or line break, which would break the one line it's shown
/// on, or a bidirectional override or isolate, which can make a name read as another.
fn forbidden(c: char) -> bool {
    c.is_control()
        || matches!(
            c,
            '\u{2028}' | '\u{2029}' | '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}'
        )
}

/// A display name: trimmed, 1 to [`MAX_NAME_BYTES`] bytes on one line, with no character [`forbidden`] refuses.
pub fn clean_name(raw: &str) -> Result<String, RenameRefusal> {
    let name = raw.trim();
    if name.is_empty() || name.len() > MAX_NAME_BYTES || name.chars().any(forbidden) {
        return Err(RenameRefusal::InvalidName);
    }
    Ok(name.to_string())
}

/// Whether a rename writes anything, and what. The name is checked first, so an invalid one is refused even when it would
/// trim to the current name's spelling.
pub fn decide_rename(current: &str, requested: &str) -> Result<RenameChange, RenameRefusal> {
    let name = clean_name(requested)?;
    if name == current {
        return Ok(RenameChange::Unchanged);
    }
    Ok(RenameChange::Rename(name))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trims_and_keeps_a_one_line_name() {
        assert_eq!(clean_name("  Gigi  "), Ok("Gigi".to_string()));
        assert_eq!(
            clean_name("Code agent · Rivera Labs"),
            Ok("Code agent · Rivera Labs".to_string())
        );
        assert_eq!(clean_name("エージェント"), Ok("エージェント".to_string()));
    }

    #[test]
    fn refuses_an_empty_name() {
        for raw in ["", "   ", "\t"] {
            assert_eq!(clean_name(raw), Err(RenameRefusal::InvalidName), "{raw:?}");
        }
        assert_eq!(RenameRefusal::InvalidName.code(), "invalid_argument");
        assert_eq!(RenameRefusal::InvalidName.status(), 400);
    }

    #[test]
    fn counts_its_length_in_bytes_after_trimming() {
        let longest = "a".repeat(MAX_NAME_BYTES);
        assert_eq!(clean_name(&format!(" {longest} ")), Ok(longest.clone()));
        assert_eq!(
            clean_name(&format!("{longest}a")),
            Err(RenameRefusal::InvalidName)
        );
        // 67 three-byte characters are 201 bytes.
        assert_eq!(
            clean_name(&"エ".repeat(67)),
            Err(RenameRefusal::InvalidName)
        );
        assert!(clean_name(&"エ".repeat(66)).is_ok());
    }

    #[test]
    fn refuses_line_breaks_controls_and_direction_overrides() {
        for raw in [
            "Hari\nGigi",
            "Hari\rGigi",
            "Hari\u{0}",
            "Hari\u{7F}x",
            "Hari\u{2028}Gigi",
            "Hari\u{2029}Gigi",
            "Hari\u{202E}igiG",
            "Hari\u{2066}x\u{2069}",
            "Hari\u{200F}",
        ] {
            assert_eq!(clean_name(raw), Err(RenameRefusal::InvalidName), "{raw:?}");
        }
    }

    #[test]
    fn renames_to_a_new_name_and_writes_nothing_for_the_same_one() {
        assert_eq!(
            decide_rename("Hari", "Gigi"),
            Ok(RenameChange::Rename("Gigi".to_string()))
        );
        assert_eq!(decide_rename("Hari", " Hari "), Ok(RenameChange::Unchanged));
        // Case is part of the name.
        assert_eq!(
            decide_rename("Hari", "hari"),
            Ok(RenameChange::Rename("hari".to_string()))
        );
    }

    #[test]
    fn checks_the_name_before_comparing() {
        assert_eq!(decide_rename("", ""), Err(RenameRefusal::InvalidName));
        assert_eq!(
            decide_rename("Ha\nri", "Ha\nri"),
            Err(RenameRefusal::InvalidName)
        );
        // A trailing line break is trimmed away, like any other outer whitespace.
        assert_eq!(decide_rename("Hari", "Hari\n"), Ok(RenameChange::Unchanged));
    }

    #[test]
    fn a_swapped_pair_is_put_right_either_way() {
        // Names aren't unique, so both orders work: straight across, or through a temporary name.
        assert_eq!(
            decide_rename("Gigi", "Hari"),
            Ok(RenameChange::Rename("Hari".to_string()))
        );
        assert_eq!(
            decide_rename("Hari", "Gigi"),
            Ok(RenameChange::Rename("Gigi".to_string()))
        );
        assert_eq!(
            decide_rename("Gigi", "temp"),
            Ok(RenameChange::Rename("temp".to_string()))
        );
    }
}
