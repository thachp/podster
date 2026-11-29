//! Who may read and who may change an app's environment variables (`docs/spec/APP-ENV.md`, section 3; decision 277,
//! stage 1: plain variables only). Denies by default.
//!
//! | Action | Who |
//! | --- | --- |
//! | Add, change, remove ([`authorize_app_env_change`]) | The room's owner or an admin, **as a person**, whose place in their organization still holds. **Never an agent,** whatever role is stored for it, plain variables included: once outbound exists a plain `API_BASE_URL` decides where an app sends what it holds |
//! | Read names, kinds and plain values ([`app_env_view`], [`EnvView::Values`]) | A person who is the room's owner, an admin or a member; an agent that is a member with the Member or Coordinator preset |
//! | Read names and kinds only ([`EnvView::Names`]) | Any other agent with a role but a guest's: a member whose grant was narrowed from those presets, or one stored as owner or admin, which holds a guest's scope |
//! | Nothing ([`EnvView::Nothing`]) | Guests, person or agent; anyone here only through a public claim; anyone with no role |
//!
//! No one ever reads a secret's value; the secret slice adds them, and this table's read gives a secret's name and kind
//! only. An organization admin's oversight of their agent (decision 7) gives no variable read: a variable is the room's.
use crate::{Caller, Preset, PrincipalKind, Role};

/// What a caller sees of the room's variables.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EnvView {
    /// Names, kinds and plain values.
    Values,
    /// Names and kinds; no value.
    Names,
    /// Nothing: the read is `not_allowed`.
    Nothing,
}

/// What `caller` sees of the room's variables. `through_public_claim` is whether they are here only through one.
pub fn app_env_view(caller: &Caller, through_public_claim: bool) -> EnvView {
    if through_public_claim {
        return EnvView::Nothing;
    }
    match (caller.kind, caller.role) {
        (_, Role::None | Role::Guest) => EnvView::Nothing,
        (PrincipalKind::Person, Role::Owner | Role::Admin | Role::Member) => EnvView::Values,
        (PrincipalKind::Agent, Role::Member) => match caller.scopes.preset() {
            Some(Preset::Member | Preset::Coordinator) => EnvView::Values,
            _ => EnvView::Names,
        },
        (PrincipalKind::Agent, Role::Owner | Role::Admin) => EnvView::Names,
    }
}

/// Why a change was refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EnvDenial {
    /// `not_a_participant`: no role in the room.
    NotParticipant,
    /// `not_allowed`: an agent, whatever its role; a person who isn't the owner or an admin; or one whose authority no
    /// longer holds.
    NotAllowed,
}

impl EnvDenial {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            EnvDenial::NotParticipant => "not_a_participant",
            EnvDenial::NotAllowed => "not_allowed",
        }
    }
}

/// Whether `caller` may add, change or remove a variable. `authority_holds` is whether their owner or admin place
/// still stands, read from their own organization.
pub fn authorize_app_env_change(caller: &Caller, authority_holds: bool) -> Result<(), EnvDenial> {
    if caller.role == Role::None {
        return Err(EnvDenial::NotParticipant);
    }
    if crate::release::holds_release_authority(caller.kind, caller.role, authority_holds) {
        Ok(())
    } else {
        Err(EnvDenial::NotAllowed)
    }
}
