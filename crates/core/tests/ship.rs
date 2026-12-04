use podster_core::ship::{check_on, switch, Ship, ShipError};

#[test]
fn ship_is_on_unless_turned_off_and_locked_off_on_an_existing_repository() {
    assert_eq!(
        Ship::of(None, false),
        Ship {
            on: true,
            locked: false
        }
    );
    assert_eq!(
        Ship::of(Some(false), false),
        Ship {
            on: false,
            locked: false
        }
    );
    assert_eq!(
        Ship::of(Some(true), false),
        Ship {
            on: true,
            locked: false
        }
    );
    // A working copy of an existing repository locks it off, whatever was stored before the link.
    for set in [None, Some(true), Some(false)] {
        assert_eq!(
            Ship::of(set, true),
            Ship {
                on: false,
                locked: true
            },
            "{set:?}"
        );
    }
}

#[test]
fn a_ship_write_goes_ahead_only_while_ship_is_on() {
    assert_eq!(check_on(Ship::of(None, false)), Ok(()));
    assert_eq!(check_on(Ship::of(Some(false), false)), Err(ShipError::Off));
    assert_eq!(check_on(Ship::of(Some(true), true)), Err(ShipError::Off));
}

#[test]
fn a_switch_changes_only_what_differs_and_never_turns_a_locked_room_on() {
    let on = Ship::of(None, false);
    let off = Ship::of(Some(false), false);
    let locked = Ship::of(None, true);
    assert_eq!(switch(on, false), Ok(true));
    assert_eq!(switch(on, true), Ok(false));
    assert_eq!(switch(off, true), Ok(true));
    assert_eq!(switch(off, false), Ok(false));
    assert_eq!(switch(locked, true), Err(ShipError::Locked));
    assert_eq!(switch(locked, false), Ok(false));
}
