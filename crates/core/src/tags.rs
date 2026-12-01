//! A workroom's tags (issue 782; the architect's ruling 3 of 2026-12-01): free-text keywords beside its brief. Pure: the
//! Workspace hands this what a request sent, and stores what it answers.
//!
//! A tag is trimmed and lowercased, one line of 1 to [`MAX_TAG_CHARS`] characters with no control characters. A room
//! holds at most [`MAX_TAGS`]. A set is given whole and replaces the room's: a tag given twice, after normalizing, is kept
//! once, where it first appeared. Tags are text to read: nothing in Podster acts on one, and none is ever public.

/// Tags in a room.
pub const MAX_TAGS: usize = 10;
/// One tag, in Unicode scalar values, after trimming and lowercasing.
pub const MAX_TAG_CHARS: usize = 32;

/// Why a set of tags was refused. The Workspace answers each with its stable code.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TagError {
    /// `invalid_argument`: a tag that's empty, too long or holds a control character.
    InvalidArgument,
    /// `limit_exceeded`: more than [`MAX_TAGS`] distinct tags.
    LimitExceeded,
}

/// One tag as the room keeps it: trimmed and lowercased.
pub fn normalize_tag(given: &str) -> Result<String, TagError> {
    let tag = given.trim().to_lowercase();
    let length = tag.chars().count();
    if length == 0 || length > MAX_TAG_CHARS || tag.chars().any(char::is_control) {
        return Err(TagError::InvalidArgument);
    }
    Ok(tag)
}

/// A whole set of tags as the room keeps it, in the order given, each once. An empty set clears the room's tags.
pub fn normalize_tags<'a>(
    given: impl IntoIterator<Item = &'a str>,
) -> Result<Vec<String>, TagError> {
    let mut kept: Vec<String> = Vec::new();
    for raw in given {
        let tag = normalize_tag(raw)?;
        if !kept.contains(&tag) {
            kept.push(tag);
        }
    }
    if kept.len() > MAX_TAGS {
        return Err(TagError::LimitExceeded);
    }
    Ok(kept)
}

impl TagError {
    // codes: errors
    pub fn code(&self) -> &'static str {
        match self {
            TagError::InvalidArgument => "invalid_argument",
            TagError::LimitExceeded => "limit_exceeded",
        }
    }
}
