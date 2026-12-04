//! Test builds only (the `failpoints` feature): a room whose alarms the test runs itself (review standard 1).
//!
//! A command leaves the room's alarm due at once, and the test runtime runs it on its own, beside the test. A test that
//! then wrote the room's rows directly and ran its own pass raced that run, which took or skipped the step the test
//! asserted on. A room a test gave the table `test_alarms_manual` has its alarms under the test's control instead: the
//! runtime's own firing of the alarm does nothing there, and the job runs only when the test asks for a pass, through
//! [`INTERNAL_TEST_ALARM_PASS`]. Alarms are still set as before; one due at once is taken by that firing, which runs
//! nothing, so the test reads it from what the room recorded when it set it ([`arming`]), and from what the firing
//! recorded ([`held`]).
//!
//! The record is made as the room sets its alarm, not only when the firing comes, because the runtime takes an alarm
//! a turn before it calls the handler: it marks the alarm as running, so a read of the stored alarm gives null, and
//! then waits for the room's turn to run the handler. A test's read can get that turn first (PR 916's run, where a
//! nudge's wake due at once read as none 4 times in 6 under a full shard). The room's own record has no such gap.
//!
//! The module is compiled only with the feature (`mod test_alarms` is under it in `workspace.rs`), so a deployed build
//! has neither the route nor the read. Each item carries the attribute too, where the source guard in
//! `test/takedown.spec.ts` looks for it, and `test/app-hostname.spec.ts` checks this file's guards by name.

use worker::SqlStorage;

/// The test's own pass: one whole run of the room's alarm job, in its turn.
#[cfg(feature = "failpoints")]
pub(crate) const INTERNAL_TEST_ALARM_PASS: &str = "/internal/test-alarm-pass";

/// Whether the runtime's own firing of the room's alarm does nothing, because the test runs the room's passes itself.
/// A table that can't be read leaves the runtime's firing to run the job, as a room without the table has it.
#[cfg(feature = "failpoints")]
pub(super) fn held_for_the_test(sql: &SqlStorage) -> bool {
    crate::store::rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_alarms_manual'",
        vec![],
    )
    .is_ok_and(|found| !found.is_empty())
}

/// Records the alarm the room is about to set, in ms, as the one row of `test_alarms_manual`, before the room sets it,
/// so no firing can take it unrecorded. It replaces what was recorded, a taken alarm included: the alarm set is the
/// room's next one. Called beside each `set_alarm` of the room's own (`workspace.rs`, `repo_tokens.rs`), in test builds
/// only. A room whose alarms aren't the test's records nothing. It isn't named `setting`: `scripts/setting-names.mjs`
/// reads a file that calls `setting(` as one that reads Worker settings, and would count the file's secret names as
/// settings (PR 928's selftest run, on `repo_tokens.rs`).
#[cfg(feature = "failpoints")]
pub(super) fn arming(sql: &SqlStorage, at: i64) {
    if !held_for_the_test(sql) {
        return;
    }
    let recorded =
        crate::store::exec(sql, "DELETE FROM test_alarms_manual", vec![]).and_then(|_| {
            crate::store::exec(
                sql,
                "INSERT INTO test_alarms_manual (x) VALUES (?)",
                vec![at.into()],
            )
        });
    if let Err(error) = recorded {
        worker::console_error!(
            "test alarms: an alarm set wasn't recorded: {:?}",
            error.code()
        );
    }
}

/// Records the alarm the runtime's firing took, as a row of `test_alarms_manual` holding when it was due, so the test's
/// `nextAlarm` still reports it until a pass of the test's own runs the job (`apps/api/test/alarm.ts` clears the rows
/// then). The time due is the alarm as set, or now if it can't be read: either way it came due at once.
#[cfg(feature = "failpoints")]
pub(super) async fn held(state: &worker::State) {
    let now = worker::Date::now().as_millis() as i64;
    let due = state
        .storage()
        .get_alarm()
        .await
        .ok()
        .flatten()
        .map_or(now, |at| at.min(now));
    if let Err(error) = crate::store::exec(
        &state.storage().sql(),
        "INSERT INTO test_alarms_manual (x) VALUES (?)",
        vec![due.into()],
    ) {
        worker::console_error!(
            "test alarms: a held alarm wasn't recorded: {:?}",
            error.code()
        );
    }
}
