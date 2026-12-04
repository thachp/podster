//! The room's Ship switch (issue 891; the architect's rulings 23, 31 and 32 of 2026-12-03): whether the room releases and
//! previews through Podster at all. Pure: what the room's state is, whether a Ship write may go ahead, and what a switch
//! changes. Who may turn it is `podster_policy::ship`.
//!
//! - **On by default.** A room with no setting has Ship on, so every room made before the switch keeps releasing as it
//!   did, with no backfill.
//! - **Off and locked on an existing repository.** A room whose repository is a working copy of someone's own
//!   (`upstream`) has Ship off whatever is stored, and it can't be turned on there: approved work goes to that repository
//!   as a pull request, and its owner deploys it their own way.
//! - **Off refuses every Ship write** with `ship_off`: a new release, its approval or decline, a rollback, a preview's
//!   request or deletion, the release configuration, the custom hostnames and the app's variables. Turning Ship on is the
//!   one Ship write still allowed. Reads go on.
//! - **Off is never a takedown.** Nothing is unpublished, deleted or cancelled by turning it off: a release already
//!   committing finishes, a running preview stays until it expires, and the live release keeps serving. The takedown
//!   path stays decision 204's own.

/// Why a Ship write, or a switch, is refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShipError {
    /// `ship_off`: the room has Ship off, so no Ship write goes ahead until it's on again.
    Off,
    /// `ship_locked`: the room is on an existing repository, where Ship is off and can't be turned on.
    Locked,
}

/// The room's Ship state as its rows give it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ship {
    /// Whether the room has Ship on now.
    pub on: bool,
    /// Whether it's off because the room is on an existing repository, and can't be turned on.
    pub locked: bool,
}

impl Ship {
    /// The room's state from its stored setting, if any, and whether its repository link is a working copy of an existing
    /// repository. A link of that kind locks Ship off, whatever was stored before it.
    pub fn of(set: Option<bool>, upstream_link: bool) -> Self {
        if upstream_link {
            Self {
                on: false,
                locked: true,
            }
        } else {
            Self {
                on: set.unwrap_or(true),
                locked: false,
            }
        }
    }
}

/// Whether a Ship write may go ahead: only while Ship is on. Checked after who is asking, and before anything about what
/// is asked, so a room with Ship off always answers as off. Reads never ask this.
pub fn check_on(ship: Ship) -> Result<(), ShipError> {
    if ship.on {
        Ok(())
    } else {
        Err(ShipError::Off)
    }
}

/// What turning Ship to `on` does: `Ok(true)` when it changes the room, `Ok(false)` when Ship is already so, which writes
/// nothing. Turning it on in a locked room is refused `ship_locked`; turning it off there is already so.
pub fn switch(ship: Ship, on: bool) -> Result<bool, ShipError> {
    if ship.locked && on {
        return Err(ShipError::Locked);
    }
    Ok(ship.on != on)
}
