//! Who may read and who may change a room's managed app services (`docs/spec/MANAGED-SERVICES.md`, section 3; decision
//! 279, question 1). Denies by default.
//!
//! | Action | Who |
//! | --- | --- |
//! | Add, disconnect, reconnect ([`authorize_app_service_change`]) | The room's owner or an admin, **as a person**, whose place in their organization still holds. **Never an agent,** whatever role or scope is stored for it |
//! | Read the whole set ([`app_services_view`], `Full`) | A person who is the room's owner, an admin or a member |
//! | Read binding names, kinds and states only (`Names`) | An agent with a role but a guest's (the architect's ruling on PR 1018: never who added one, a service's ID, times or deletions) |
//! | Nothing | Guests, person or agent; anyone here only through a public claim; anyone with no role |
//!
//! **No one** reads a database's name, ID or provider in the product, and no one ever reads its contents or row counts
//! (decision 267). An organization admin's oversight of their agent (decision 7) gives nothing here: a service is the
//! room's.
use crate::{Caller, PrincipalKind, Role};

/// What a caller sees of the room's services.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServicesView {
    /// Everything the read holds: each service's ID, binding name, kind, state, who added it and when, each environment's
    /// database state, and the deletions owed by service ID. Never a name or an ID of a database. People only.
    Full,
    /// Binding names, kinds, states and each environment's database state, and the set's version and limits: no service
    /// ID, no person, no time and no deletions. Agents with a role but a guest's.
    Names,
    /// Nothing: the read is `not_allowed`.
    Nothing,
}

/// What `caller` sees of the room's services. `through_public_claim` is whether they are here only through one.
pub fn app_services_view(caller: &Caller, through_public_claim: bool) -> ServicesView {
    if through_public_claim {
        return ServicesView::Nothing;
    }
    match caller.role {
        Role::None | Role::Guest => ServicesView::Nothing,
        Role::Owner | Role::Admin | Role::Member if caller.kind == PrincipalKind::Person => {
            ServicesView::Full
        }
        Role::Owner | Role::Admin | Role::Member => ServicesView::Names,
    }
}

/// Why a change was refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServiceDenial {
    /// `not_a_participant`: no role in the room.
    NotParticipant,
    /// `not_allowed`: an agent, whatever its role; a person who isn't the owner or an admin; or one whose authority no
    /// longer holds.
    NotAllowed,
}

impl ServiceDenial {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            ServiceDenial::NotParticipant => "not_a_participant",
            ServiceDenial::NotAllowed => "not_allowed",
        }
    }
}

/// Whether `caller` may add, disconnect or reconnect a service. `authority_holds` is whether their owner or admin place
/// still stands, read from their own organization. The same people as release configuration (decision 215).
pub fn authorize_app_service_change(
    caller: &Caller,
    authority_holds: bool,
) -> Result<(), ServiceDenial> {
    if caller.role == Role::None {
        return Err(ServiceDenial::NotParticipant);
    }
    if crate::release::holds_release_authority(caller.kind, caller.role, authority_holds) {
        Ok(())
    } else {
        Err(ServiceDenial::NotAllowed)
    }
}
