//! Who may set a person member's access preset, and to what (the architect's ruling 114 of 2026-12-15). Denies by default.
//! No I/O.
//!
//! The room's owner or a human admin may set a person member's preset to Member or Coordinator through `setMemberAccess`.
//! Preset only: a person's scopes are never adjusted one by one, no other preset is given this way, and the role stays
//! member, so guest, admin and owner never come through this route. Nobody changes their own preset, and a guest, an
//! admin or the owner is never the target. Agents' presets and scopes follow decision 20, unchanged, elsewhere.
//!
//! Amended 2026-12-15 after security review: the target must hold their place through the room's own organization, as for
//! admin (decision 245). A person here from another organization stays as they joined, Member included, so the route refuses
//! them whatever preset is asked.
use crate::{Caller, Preset, PrincipalKind, Role};

/// Why a person's preset change is refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PersonPresetRefusal {
    /// `not_allowed`: the caller may not change this person's preset.
    NotAllowed,
    /// `invalid_argument`: the request asks for something this route never does for a person.
    InvalidArgument,
}

/// The preset a person member gets, or why not. `target_is_caller`, `target_is_owner` and `target_in_room_org` (their row's
/// organization is the room's own) come from current room state; `adjusts_scopes` is whether the request named any scope.
pub fn person_preset_change(
    caller: &Caller,
    target_is_caller: bool,
    target_is_owner: bool,
    target_in_room_org: bool,
    target_role: Role,
    preset: Option<Preset>,
    adjusts_scopes: bool,
) -> Result<Preset, PersonPresetRefusal> {
    let human_manager =
        caller.kind == PrincipalKind::Person && matches!(caller.role, Role::Owner | Role::Admin);
    if !human_manager
        || target_is_caller
        || target_is_owner
        || !target_in_room_org
        || target_role != Role::Member
    {
        return Err(PersonPresetRefusal::NotAllowed);
    }
    match preset {
        Some(p @ (Preset::Member | Preset::Coordinator)) if !adjusts_scopes => Ok(p),
        _ => Err(PersonPresetRefusal::InvalidArgument),
    }
}
