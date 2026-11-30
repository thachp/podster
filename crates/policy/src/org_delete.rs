//! Who may delete an organization (decision 278, the owner's ruling of 2026-11-29: "organizations they created or is the
//! only admin"). Denies by default.
//!
//! | Caller | May delete |
//! | --- | --- |
//! | An agent | Never |
//! | Someone outside the organization | Never, and they learn nothing: `NotFound` |
//! | A personal organization's owner | Never: a personal organization can't be deleted (`PersonalOrganization`) |
//! | A member who isn't an admin | Never |
//! | An admin who is its original creator, on their original membership, still an admin | Yes, over other admins |
//! | An admin who is its only admin | Yes |
//! | Any other admin | Never |
//!
//! Every fact is the gateway's, read from its current directory rows on the one field only the delete path sets, never
//! anything a client sends. A creator who left, rejoined or was demoted isn't the original creator any more (answer 2),
//! and may still qualify as the only admin. Whether the organization still holds workrooms, and the typed name, are
//! `podster_core::org_delete`'s, run after this.

use crate::PrincipalKind;

/// What the gateway's directory says about the organization and the caller, at the moment it took the delete's lock.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OrgDeleteFacts {
    /// A personal organization: each person's own, re-created if missing. Never deleted.
    pub personal: bool,
    /// The caller holds a membership row in it.
    pub caller_is_member: bool,
    /// That row's role is `admin`.
    pub caller_is_admin: bool,
    /// The caller created it and that row is their original one (its `created_at` is the organization's own), still an admin.
    pub caller_is_original_creator: bool,
    /// How many membership rows have the role `admin`. Pending admin invitations don't count.
    pub admin_count: u32,
}

/// Why a delete is refused on who is asking.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OrgDeleteDenied {
    /// Not in the organization: it answers as missing.
    NotFound,
    /// A personal organization.
    PersonalOrganization,
    /// An agent, a member, or an admin who is neither the original creator nor the only admin.
    NotAllowed,
}

impl OrgDeleteDenied {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            OrgDeleteDenied::NotFound => "not_found",
            OrgDeleteDenied::PersonalOrganization => "personal_organization",
            OrgDeleteDenied::NotAllowed => "not_allowed",
        }
    }

    /// The status the API answers with.
    pub fn status(self) -> u16 {
        match self {
            OrgDeleteDenied::NotFound => 404,
            OrgDeleteDenied::PersonalOrganization | OrgDeleteDenied::NotAllowed => 403,
        }
    }
}

/// Whether this caller may delete the organization the facts describe.
pub fn authorize_org_delete(
    kind: PrincipalKind,
    facts: &OrgDeleteFacts,
) -> Result<(), OrgDeleteDenied> {
    if kind != PrincipalKind::Person {
        return Err(OrgDeleteDenied::NotAllowed);
    }
    if !facts.caller_is_member {
        return Err(OrgDeleteDenied::NotFound);
    }
    if facts.personal {
        return Err(OrgDeleteDenied::PersonalOrganization);
    }
    if !facts.caller_is_admin {
        return Err(OrgDeleteDenied::NotAllowed);
    }
    if facts.caller_is_original_creator || facts.admin_count == 1 {
        return Ok(());
    }
    Err(OrgDeleteDenied::NotAllowed)
}
