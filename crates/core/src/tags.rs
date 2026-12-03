//! A workroom's tags (issue 782; the architect's ruling 3 of 2026-12-01): free-text keywords beside its brief. Pure: the
//! Workspace hands this what a request sent, and stores what it answers.
//!
//! A tag is trimmed and lowercased, one line of 1 to [`MAX_TAG_CHARS`] characters with no control characters. A room
//! holds at most [`MAX_TAGS`]. A set is given whole and replaces the room's: a tag given twice, after normalizing, is kept
//! once, where it first appeared. Tags are text to read: nothing in Podster acts on one. A room's tags reach
//! Explore only while the room is public and listed there (issue 838, ruling 10 of 2026-12-02), and no other public read.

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
///
/// It stops at the first distinct tag past [`MAX_TAGS`], so a long list costs at most `MAX_TAGS` comparisons a tag and
/// is never deduplicated whole. A bad tag before that point refuses the set as `InvalidArgument`; one after it isn't
/// looked at, and the set is refused as `LimitExceeded`.
pub fn normalize_tags<'a>(
    given: impl IntoIterator<Item = &'a str>,
) -> Result<Vec<String>, TagError> {
    let mut kept: Vec<String> = Vec::with_capacity(MAX_TAGS);
    for raw in given {
        let tag = normalize_tag(raw)?;
        if !kept.contains(&tag) {
            if kept.len() == MAX_TAGS {
                return Err(TagError::LimitExceeded);
            }
            kept.push(tag);
        }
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
