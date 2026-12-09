//! Deleting a workroom (decision 276, the owner's ruling of 2026-11-29): what decides whether a delete may go ahead, and
//! how long a deleted room's data is kept before it's erased. Who may delete is `podster_policy`'s
//! (`WorkroomAction::DeleteRoom`, the room's owner alone, as a person); the Workspace object commits the effects.
//!
//! A delete is soft for [`DELETED_ROOM_KEPT_MS`]: the room answers nobody from the moment it's deleted, and its tasks,
//! messages, plans and files are kept that long, so an operator can still recover it, then erased by the room's own alarm.
//! Approved work stays as ID-only lines, so a contributor's track record outlives the room.

/// How long a deleted room's data is kept before it's erased: 7 days (decision 276), in which a Podster operator may restore
/// it.
pub const DELETED_ROOM_KEPT_MS: i64 = 7 * 24 * 60 * 60 * 1000;

/// The owner-approved words for a deleted room (the owner, 2026-11-29, "Approve it"; decision 276), exactly. They replace the
/// 2026-11-17 data wording for rooms only: a room's rows live in its Durable Object, whose point-in-time recovery reaches 30
/// days back. Anything a person is shown about a deleted room carries them.
pub const ROOM_DELETED_NOTICE: &str = "Your workroom is deleted now, and nothing can read it. Podster's operators can restore it for 7 days. After that its contents are erased, though Cloudflare keeps a backup of the room's records for up to 30 more days; its files are gone for good.";

/// What an operator's restore says of a room that had an app (decision 276; `docs/spec/MANAGED-SERVICES.md` section 8,
/// decision 279, question 5; the architect's ruling 90 of 2026-12-08), exactly. The delete retired the room's label, so
/// its store and its managed databases were owed their deletion at once; a restore never cancels that, and Podster doesn't
/// undelete them. The restore's answer carries it whenever the room ever had an app's label.
pub const ROOM_RESTORED_WITHOUT_APP_DATA: &str = "Restoring this room doesn’t bring back its app data. Its app’s store and databases were deleted when the room was deleted, or are still being deleted. Cloudflare keeps a recoverable copy for up to 7 days, which Podster doesn’t restore.";

/// What the room looks like to a delete, read from its current state.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RoomDeleteFacts<'a> {
    /// The room's current name.
    pub name: &'a str,
    /// The name the person typed to confirm, exactly as sent.
    pub confirm_name: &'a str,
    /// An operator has suspended the room's public surface (moderation).
    pub suspended: bool,
    /// The room is already deleted.
    pub deleted: bool,
}

/// Why a delete can't go ahead.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RoomDeleteRefusal {
    /// Already deleted: it answers as a missing room, to everyone.
    AlreadyDeleted,
    /// Moderation has the room suspended. Deleting would end what a takedown holds, so it waits until the suspension is lifted.
    Suspended,
    /// The typed name isn't exactly the room's current name.
    NameMismatch,
}

impl RoomDeleteRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            RoomDeleteRefusal::AlreadyDeleted => "workspace_not_found",
            RoomDeleteRefusal::Suspended => "workspace_suspended",
            RoomDeleteRefusal::NameMismatch => "name_mismatch",
        }
    }

    /// The status the API answers with.
    pub fn status(self) -> u16 {
        match self {
            RoomDeleteRefusal::AlreadyDeleted => 404,
            RoomDeleteRefusal::Suspended | RoomDeleteRefusal::NameMismatch => 409,
        }
    }
}

/// Whether the room may be deleted now. An archived room may. The name must match exactly: no trimming and no case folding,
/// so what was typed is the room the person meant.
pub fn decide_room_delete(facts: &RoomDeleteFacts<'_>) -> Result<(), RoomDeleteRefusal> {
    if facts.deleted {
        return Err(RoomDeleteRefusal::AlreadyDeleted);
    }
    if facts.suspended {
        return Err(RoomDeleteRefusal::Suspended);
    }
    if facts.confirm_name != facts.name {
        return Err(RoomDeleteRefusal::NameMismatch);
    }
    Ok(())
}

/// When a room deleted at `deleted_at` has its data erased.
pub fn erase_at(deleted_at: i64) -> i64 {
    deleted_at.saturating_add(DELETED_ROOM_KEPT_MS)
}

/// Whether a room deleted at `deleted_at` is due its erasure at `now`.
pub fn erase_due(deleted_at: i64, now: i64) -> bool {
    now >= erase_at(deleted_at)
}

/// What a deleted room looks like to a Podster operator's restore, read from its current state.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RoomRestoreFacts {
    /// The room is deleted now.
    pub deleted: bool,
    /// When it was deleted, if it is.
    pub deleted_at: Option<i64>,
    /// Its content has already been erased.
    pub erased: bool,
}

/// Why a restore can't go ahead.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RoomRestoreRefusal {
    /// The room isn't deleted: there is nothing to restore.
    NotDeleted,
    /// The 7 days have passed, or the erasure has already run: nothing is left to bring back.
    WindowClosed,
}

impl RoomRestoreRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            RoomRestoreRefusal::NotDeleted => "invalid_transition",
            RoomRestoreRefusal::WindowClosed => "restore_window_closed",
        }
    }

    /// The status the API answers with.
    pub fn status(self) -> u16 {
        409
    }
}

/// Whether a deleted room may be restored at `now`: deleted, its content not yet erased, and within
/// [`DELETED_ROOM_KEPT_MS`] of its deletion. The erasure and the restore read the same moment, so neither can follow the
/// other's window.
pub fn decide_room_restore(facts: &RoomRestoreFacts, now: i64) -> Result<(), RoomRestoreRefusal> {
    let Some(deleted_at) = facts.deleted_at.filter(|_| facts.deleted) else {
        return Err(RoomRestoreRefusal::NotDeleted);
    };
    if facts.erased || erase_due(deleted_at, now) {
        return Err(RoomRestoreRefusal::WindowClosed);
    }
    Ok(())
}
