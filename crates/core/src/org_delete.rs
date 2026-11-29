//! Deleting an organization (decision 278, the owner's ruling of 2026-11-29): what decides whether a delete may go ahead
//! once `podster_policy::org_delete` has said who may, how long a deleted organization is kept before its details are
//! erased, and whether a Podster operator may still restore it. The organization's own `Principal` object commits the
//! effects; the gateway's directory follows.
//!
//! A delete is refused while the organization still holds any workroom (answer 1): nothing cascades, so a room keeps its
//! owner's ruling (decision 276). A room deleted and still restorable doesn't count once its slot was given back.

/// How long a deleted organization is kept before its details are erased: 7 days, in which a Podster operator may restore
/// it (answer 3).
pub const DELETED_ORG_KEPT_MS: i64 = 7 * 24 * 60 * 60 * 1000;

/// The owner's words for a deleted organization, exactly (answer 4).
pub const ORG_DELETED_NOTICE: &str = "Your organization is deleted now, and nothing can act for it. Podster's operators can restore it for 7 days. After that its details are erased, though Cloudflare keeps a backup of its records for up to 30 more days.";

/// The most agents a delete lists for its disconnect, as the gateway reads them from its directory. An organization with
/// more is refused rather than left with agents nobody disconnects.
pub const MAX_AGENTS_DISCONNECTED: usize = 500;

/// What the organization looks like to a delete, read from its own object and the gateway's facts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OrgDeleteState<'a> {
    /// The organization's name, as the gateway's directory holds it.
    pub name: &'a str,
    /// The name the person typed to confirm, exactly as sent.
    pub confirm_name: &'a str,
    /// Workrooms whose slots the organization still holds, archived ones included.
    pub rooms_held: usize,
    /// How many agents the gateway listed.
    pub agents: usize,
    /// It is already deleted.
    pub deleted: bool,
}

/// Why a delete can't go ahead.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OrgDeleteRefusal {
    /// Already deleted: nothing more to do.
    AlreadyDeleted,
    /// The typed name isn't exactly the organization's name.
    NameMismatch,
    /// It still holds workrooms; their IDs go with the refusal.
    HasWorkrooms,
    /// More agents than one delete disconnects.
    TooManyAgents,
}

impl OrgDeleteRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            OrgDeleteRefusal::AlreadyDeleted => "organization_deleted",
            OrgDeleteRefusal::NameMismatch => "name_mismatch",
            OrgDeleteRefusal::HasWorkrooms => "organization_has_workrooms",
            OrgDeleteRefusal::TooManyAgents => "limit_exceeded",
        }
    }

    /// The status the API answers with.
    pub fn status(self) -> u16 {
        409
    }
}

/// Whether the organization may be deleted now. The name must match exactly: no trimming and no case folding. Workrooms are
/// checked after the name, so a mistyped name never lists them.
pub fn decide_org_delete(state: &OrgDeleteState<'_>) -> Result<(), OrgDeleteRefusal> {
    if state.deleted {
        return Err(OrgDeleteRefusal::AlreadyDeleted);
    }
    if state.confirm_name != state.name {
        return Err(OrgDeleteRefusal::NameMismatch);
    }
    if state.rooms_held > 0 {
        return Err(OrgDeleteRefusal::HasWorkrooms);
    }
    if state.agents > MAX_AGENTS_DISCONNECTED {
        return Err(OrgDeleteRefusal::TooManyAgents);
    }
    Ok(())
}

/// When an organization deleted at `deleted_at` stops being restorable and has its details erased.
pub fn erase_at(deleted_at: i64) -> i64 {
    deleted_at.saturating_add(DELETED_ORG_KEPT_MS)
}

/// Whether an organization deleted at `deleted_at` is due its erasure at `now`.
pub fn erase_due(deleted_at: i64, now: i64) -> bool {
    now >= erase_at(deleted_at)
}

/// What a deleted organization looks like to a Podster operator's restore, read from its own object.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OrgRestoreFacts {
    /// It is deleted now.
    pub deleted: bool,
    /// When it was deleted, if it is.
    pub deleted_at: Option<i64>,
    /// Its details have already been erased.
    pub erased: bool,
}

/// Why a restore can't go ahead.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OrgRestoreRefusal {
    /// It isn't deleted: nothing to restore.
    NotDeleted,
    /// The 7 days have passed, or the erasure has run.
    WindowClosed,
}

impl OrgRestoreRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            OrgRestoreRefusal::NotDeleted => "invalid_transition",
            OrgRestoreRefusal::WindowClosed => "restore_window_closed",
        }
    }

    /// The status the API answers with.
    pub fn status(self) -> u16 {
        409
    }
}

/// Whether a deleted organization may be restored at `now`: deleted, not yet erased, and within [`DELETED_ORG_KEPT_MS`] of
/// its deletion. The erasure and the restore read the same moment, so neither can follow the other's window.
pub fn decide_org_restore(facts: &OrgRestoreFacts, now: i64) -> Result<(), OrgRestoreRefusal> {
    let Some(deleted_at) = facts.deleted_at.filter(|_| facts.deleted) else {
        return Err(OrgRestoreRefusal::NotDeleted);
    };
    if facts.erased || erase_due(deleted_at, now) {
        return Err(OrgRestoreRefusal::WindowClosed);
    }
    Ok(())
}
