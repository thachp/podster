//! Archiving a completed task (issue 833, the architect's ruling 13 of 2026-12-02): what may change, never who. No I/O.
//!
//! - **Only a completed task is archived.** Any other status is `invalid_transition`, and so is archiving one that already is.
//! - **Archiving changes nothing else.** The task stays completed, keeps its key, link, submissions, dependencies and history,
//!   and nothing is deleted. It only leaves the room's default Board, List and Timeline.
//! - **Restoring returns it to Completed.** Only an archived task is restored; any other is `invalid_transition`.
//! - **Both are bound to the version read.** A stale `version` is `version_conflict`, so a person acts on the task they saw.
//!   Each moves the task's version on, so a reader can tell the change from an older read.
use crate::{CoreError, TaskStatus};

/// Archive or restore.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArchiveMove {
    Archive,
    Restore,
}

impl ArchiveMove {
    /// The command's verb in its path.
    pub fn from_verb(verb: &str) -> Option<ArchiveMove> {
        match verb {
            "archive" => Some(ArchiveMove::Archive),
            "restore" => Some(ArchiveMove::Restore),
            _ => None,
        }
    }

    /// Whether the task is archived once this has been done.
    pub fn archives(self) -> bool {
        self == ArchiveMove::Archive
    }
}

/// Whether `wanted` may be done to a task with this `status`, `archived` now, at `version`, by a caller who read
/// `expected_version`. The version is checked first, so a stale read is always told so.
pub fn decide_task_archive(
    wanted: ArchiveMove,
    status: TaskStatus,
    archived: bool,
    version: u64,
    expected_version: u64,
) -> Result<(), CoreError> {
    if version != expected_version {
        return Err(CoreError::VersionConflict);
    }
    // Archived tasks are only ever completed ones, so a restore checks the status too, as a guard.
    if status != TaskStatus::Completed || archived == wanted.archives() {
        return Err(CoreError::InvalidTransition);
    }
    Ok(())
}
